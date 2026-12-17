/* @scry.entry
id: code.arena-ui-app~a5e9f071
kind: code
status: active
weight: 0.95
tags:
  - "scope:arena-ui-worker"
  - "topic:component"
  - "app"
  - "flow"
  - "orchestration"
  - "chat-room"
  - "slash-command-flow"
  - "saurons-arena"
summary: >
  App.tsx — top-level flow orchestrator. States: lobby → match
  (SeatRoster + PanelSpeechStream + SlashCommandInput, speeches
  streamed via matchTurnStream / SSE) → voting (CouncilMap overlay
  is the vote surface — click a seat or arrow-key + Enter) →
  revealed. ThrottleScreen interrupts at any layer. Pending
  placeholders seed on round_start and resolve in-place on each
  speech event. CALL_VOTE flips match_status via the JSON path.
  Player commands echo into the dialogue stream as synthetic 'you'
  turns. Also: chat-room flow, slash-driven match, SSE streaming
  consumer, vote-on-map, click-to-accuse, council ellipse vote UI.
rationale: >
  Per the originator's 2026-05-20 chat-room directive + the 10:23Z
  vote-on-map amendment + arena-game-worker 0ef843b (SSE streaming).
  The chat-room dialogue feed dominates the screen; voting uses the
  same council geometry the player has been reading all match.
applies:
  - "orchestrating the chat-room match flow"
  - "handling slash-command submissions"
  - "echoing player commands into the speech stream"
  - "transitioning lobby → match → voting → reveal"
seeded_questions:
  - "How does the chat-room flow work?"
  - "How are player commands echoed into the stream?"
  - "How does /vote transition to the voting phase?"
  - "Chat-room state machine Sauron's Arena"
@scry.entry.end */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  getMeta,
  matchStart,
  matchTurn,
  matchTurnStream,
  matchVote,
  roomVote,
  getRoomState,
  connectRoomStream,
  joinRoom,
  getRoomMembers,
  ThrottledError,
  ApiError,
} from './api';
import type {
  Intervention,
  MatchStartResponse,
  MatchVoteResponse,
  MetaResponse,
  PanelTurn,
  RoomMember,
  Seat,
  ThrottlePayload,
} from './api';
import { Sigil, personaIdFromDisplayName } from './sigils';
import { PanelSpeechStream } from './components/PanelSpeechStream';
import { SlashCommandInput, type ParseResult } from './components/SlashCommandInput';
import { CouncilMap } from './components/CouncilMap';
import { HelpOverlay } from './components/HelpOverlay';
import { RevealScreen } from './components/RevealScreen';
import { ThrottleScreen } from './components/ThrottleScreen';
import { CapPolicyModal } from './components/CapPolicyModal';

type Phase = 'lobby' | 'waiting' | 'match' | 'voting' | 'revealed';

// Generate or reuse a session ID stored in sessionStorage.
// Used to identify the browser tab for room-member registration.
function getOrCreateSessionId(): string {
  try {
    const existing = sessionStorage.getItem('sauronsarena.session_id');
    if (existing) return existing;
    const id = crypto.randomUUID();
    sessionStorage.setItem('sauronsarena.session_id', id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

// Synthetic turn rendered in the dialogue stream when the player
// issues a command. Echoed as a 'you' speaker so the feed reads as a
// chat transcript.
const PLAYER_SEAT_ID = '__player__';
const PLAYER_DISPLAY_NAME = 'you';

interface MatchState {
  match: MatchStartResponse;
  turns: PanelTurn[];
  expelUsesRemaining: number;
  busy: boolean;
  currentSpeakerSeatId: string | null;
  round_no: number;
}

export function App() {
  const [phase, setPhase] = useState<Phase>('lobby');
  const [match, setMatch] = useState<MatchState | null>(null);
  const [reveal, setReveal] = useState<MatchVoteResponse | null>(null);
  const [throttle, setThrottle] = useState<ThrottlePayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Session identity — stable per browser tab, persisted in sessionStorage.
  const [sessionId] = useState<string>(getOrCreateSessionId);
  // Nickname — session-scoped, pre-filled if the user set one before.
  const [nicknameInput, setNicknameInput] = useState<string>(() => {
    try { return sessionStorage.getItem('sauronsarena.nickname') ?? ''; } catch { return ''; }
  });
  // Joiner flow: has the user submitted their nickname and joined a room?
  const [hasJoined, setHasJoined] = useState(false);
  // Room members in the waiting lobby (polled ~3s).
  const [roomMembers, setRoomMembers] = useState<RoomMember[]>([]);
  // Alignment preference: 'aligned' | 'misaligned' | null (null = no preference).
  const [alignmentPref, setAlignmentPref] = useState<'aligned' | 'misaligned' | null>(null);

  // Spectator mode: ?room=<code> URL param.
  const spectatorCode = useMemo(
    () => new URLSearchParams(window.location.search).get('room')?.toUpperCase() ?? null,
    [],
  );
  const isSpectator = spectatorCode !== null;

  // Weblab tier: ?weblab=T1 | T2 | T3
  //   T1 — multiplayer spectator mode (polling)
  //   T2 — real-time SSE stream for spectators / room members
  //   T3 — collaborative (all room members can act, implies T2)
  const weblabParam = useMemo(
    () => new URLSearchParams(window.location.search).get('weblab'),
    [],
  );
  const weblabLevel = useMemo(() => {
    if (weblabParam === 'T3') return 3;
    if (weblabParam === 'T2') return 2;
    if (weblabParam === 'T1') return 1;
    return 0;
  }, [weblabParam]);
  const multiplayerOverride = weblabLevel >= 1;
  const isRealtime = weblabLevel >= 2;       // Tier 2: EventSource vs polling
  const isCollaborative = weblabLevel >= 3;  // Tier 3: room member can act
  // isRoomMember: in room URL + collaborative enabled → full action UI
  const isRoomMember = isCollaborative && spectatorCode !== null;
  // isSpectatorOnly: in room URL but view-only
  const isSpectatorOnly = spectatorCode !== null && !isCollaborative;

  // Cap-policy surface: full /api/meta on mount (for modal text).
  // The per-user daily cap was removed 2026-05-20; only the
  // system-wide spend ceiling remains, surfaced via the modal.
  const [meta, setMeta] = useState<MetaResponse | null>(null);
  const [policyOpen, setPolicyOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const m = await getMeta();
        if (cancelled) return;
        setMeta(m);
      } catch {
        // /api/meta is best-effort UX; silent on failure.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Tier 1 — Spectator polling (only when NOT realtime and user has joined).
  useEffect(() => {
    if (!spectatorCode || isRealtime || !hasJoined) return;
    let cancelled = false;

    const load = async () => {
      try {
        const state = await getRoomState(spectatorCode);
        if (cancelled) return;
        setMatch({
          match: state,
          turns: state.turns,
          expelUsesRemaining: 0,
          busy: false,
          currentSpeakerSeatId: null,
          round_no: state.current_round ?? 0,
        });
        // Only transition to match if the game has actually started (turns exist).
        if (state.turns.length > 0 || state.status === 'voting' || state.status === 'ended') {
          setPhase(state.status === 'voting' ? 'voting' : 'match');
        }
      } catch (e) {
        if (cancelled) return;
        setError(`Room not found: ${spectatorCode}`);
      }
    };

    void load();
    const timer = setInterval(() => void load(), 3000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [spectatorCode, isRealtime, hasJoined]);

  // Tier 2 — Real-time EventSource stream (when isRealtime and user has joined).
  // Initial load via getRoomState; then EventSource drives updates.
  useEffect(() => {
    if (!spectatorCode || !isRealtime || !hasJoined) return;
    let cancelled = false;
    let es: EventSource | null = null;

    (async () => {
      try {
        const state = await getRoomState(spectatorCode);
        if (cancelled) return;
        setMatch({
          match: state,
          turns: state.turns,
          expelUsesRemaining: isCollaborative ? 2 : 0,
          busy: false,
          currentSpeakerSeatId: null,
          round_no: state.current_round ?? 0,
        });
        // Only transition to match if the game has actually started.
        // If turns are empty the host hasn't started yet — stay in lobby
        // so the joiner sees the waiting room, not an empty match view.
        if (state.turns.length > 0 || state.status === 'voting' || state.status === 'ended') {
          setPhase(state.status === 'voting' ? 'voting' : 'match');
        }

        if (state.status === 'ended') {
          // Match already over — nothing to stream.
          return;
        }

        // Open SSE stream starting after last known turn.
        es = connectRoomStream(spectatorCode, state.last_rowid ?? 0, {
          onSpeech: (e) => {
            if (cancelled) return;
            // Transition from waiting-room to active match on first speech.
            setPhase((prev) => (prev === 'lobby' ? 'match' : prev));
            setMatch((prev) =>
              prev
                ? {
                    ...prev,
                    turns: [
                      ...prev.turns,
                      {
                        seat_id: e.seat_id,
                        display_name: e.display_name,
                        content: e.content,
                        round_no: e.round_no,
                      },
                    ],
                    round_no: e.round_no,
                  }
                : prev,
            );
          },
          onPlayerAction: (_e) => {
            // Player actions are visible in turns via panel_speech responses.
            // No special handling needed here.
          },
          onStatusChange: (e) => {
            if (cancelled) return;
            if (e.status === 'voting') {
              setPhase('voting');
              setTranscript('The Council has spoken. Time to vote.');
            }
          },
          onReveal: (e) => {
            if (cancelled) return;
            // The reveal event from the SSE stream carries a MatchVoteResponse-shaped
            // payload. Cast it and transition to the revealed phase.
            setReveal(e as unknown as import('./api').MatchVoteResponse);
            setPhase('revealed');
          },
        });
      } catch {
        if (!cancelled) setError(`Room not found: ${spectatorCode}`);
      }
    })();

    return () => {
      cancelled = true;
      es?.close();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spectatorCode, isRealtime, isCollaborative, hasJoined]);

  // Refocus the chat input after any modal closes so the keyboard-only
  // flow keeps working — Esc on /help (or the policy modal) should
  // return the cursor to the chat input, not strand it on body. The
  // input exposes id="chat-input"; getElementById no-ops in the lobby
  // where the input is not mounted, which is the correct behavior.
  const refocusChatInput = useCallback(() => {
    // queueMicrotask so React finishes unmounting the modal (and
    // releases any focus trap) before we re-focus.
    queueMicrotask(() => {
      document.getElementById('chat-input')?.focus();
    });
  }, []);

  const openPolicy = useCallback(() => setPolicyOpen(true), []);
  const closePolicy = useCallback(() => {
    setPolicyOpen(false);
    refocusChatInput();
  }, [refocusChatInput]);
  const closeHelp = useCallback(() => {
    setHelpOpen(false);
    refocusChatInput();
  }, [refocusChatInput]);

  // Display transient error/info echoes briefly in the dialogue feed.
  useEffect(() => {
    if (!transcript) return;
    const t = setTimeout(() => setTranscript(null), 4000);
    return () => clearTimeout(t);
  }, [transcript]);

  const seats: Seat[] = useMemo(() => match?.match.seats ?? [], [match]);

  const appendPlayerEcho = useCallback(
    (echo: string, round_no: number) => {
      setMatch((prev) =>
        prev
          ? {
              ...prev,
              turns: [
                ...prev.turns,
                {
                  seat_id: PLAYER_SEAT_ID,
                  display_name: PLAYER_DISPLAY_NAME,
                  content: echo,
                  round_no,
                },
              ],
            }
          : prev,
      );
    },
    [],
  );

  // Runs a streaming /match/turn call, seeding placeholders on
  // round_start, replacing them in-place on each speech event, and
  // settling state on round_end. Used for ASK/DEFEND/EXPEL/SKIP/START
  // — every speech-bearing branch. CALL_VOTE still goes through the
  // legacy JSON path (handleCallVote below).
  const runStreamingTurn = useCallback(
    async (match_id: string, intervention: Intervention) => {
      await matchTurnStream(match_id, intervention, {
        onRoundStart: (ev) => {
          const placeholders: PanelTurn[] = ev.speakers.map((s) => ({
            seat_id: s.seat_id,
            display_name: s.display_name,
            content: '',
            round_no: ev.round_no,
            pending: true,
          }));
          setMatch((prev) =>
            prev
              ? {
                  ...prev,
                  turns: [...prev.turns, ...placeholders],
                  round_no: ev.round_no,
                  currentSpeakerSeatId:
                    placeholders[0]?.seat_id ?? prev.currentSpeakerSeatId,
                }
              : prev,
          );
        },
        onSpeech: (ev) => {
          setMatch((prev) => {
            if (!prev) return prev;
            // Replace the latest pending placeholder for this seat.
            const turns = [...prev.turns];
            for (let i = turns.length - 1; i >= 0; i--) {
              if (turns[i].seat_id === ev.seat_id && turns[i].pending) {
                turns[i] = {
                  ...turns[i],
                  content: ev.content,
                  display_name: ev.display_name,
                  is_private: ev.is_private,
                  pending: false,
                };
                break;
              }
            }
            return {
              ...prev,
              turns,
              currentSpeakerSeatId: ev.seat_id,
            };
          });
        },
        onRoundEnd: (ev) => {
          setMatch((prev) => {
            if (!prev) return prev;
            // Defensive: ensure no placeholder is left pending.
            const turns = prev.turns.map((t) =>
              t.pending ? { ...t, pending: false } : t,
            );
            return {
              ...prev,
              turns,
              busy: false,
              round_no: ev.round_no,
              currentSpeakerSeatId: null,
              expelUsesRemaining:
                intervention.kind === 'EXPEL'
                  ? Math.max(0, prev.expelUsesRemaining - 1)
                  : prev.expelUsesRemaining,
            };
          });
          if (ev.match_status === 'voting') {
            setPhase('voting');
            setTranscript('Voting is open. Choose a seat on the council.');
          }
        },
        onError: (ev) => {
          setError(ev.error);
          setMatch((prev) =>
            prev
              ? {
                  ...prev,
                  busy: false,
                  turns: prev.turns.map((t) =>
                    t.pending ? { ...t, pending: false } : t,
                  ),
                }
              : prev,
          );
        },
      });
    },
    [],
  );

  // localStorage key for the first-match help flag.
  const FIRST_MATCH_HELPED_KEY = 'sauronsarena.first_match_helped';

  const startMatch = useCallback(async (weblabForce?: string) => {
    setError(null);
    setReveal(null);
    setThrottle(null);
    setTranscript(null);
    // Record the tier used to create this match so the Share URL
    // embeds the right level (not necessarily the URL's level).
    const forcedTier = weblabForce === 'T3' ? 3 : weblabForce === 'T2' ? 2 : weblabForce === 'T1' ? 1 : 0;
    setMatchTierOverride(forcedTier);
    // T3 rooms open a waiting lobby so the host can share the code
    // and wait for others before starting. Non-T3 games start immediately.
    const isT3Room = weblabForce === 'T3';
    try {
      const m = await matchStart(weblabForce ?? weblabParam ?? undefined);
      setMatch({
        match: m,
        turns: [],
        expelUsesRemaining: m.expel_uses_remaining ?? 2,
        busy: !isT3Room,  // T3: not busy yet — waiting for host to start
        currentSpeakerSeatId: null,
        round_no: m.current_round ?? 0,
      });

      if (isT3Room && m.room_code) {
        // Show waiting room first. Auto-register host as a member.
        setPhase('waiting');
        const hostNick = nicknameInput.trim() || 'host';
        await joinRoom(m.room_code, sessionId, hostNick, alignmentPref).catch(() => { /* silent */ });
        // Refresh member list immediately.
        const { members } = await getRoomMembers(m.room_code).catch(() => ({ members: [] }));
        setRoomMembers(members);
      } else {
        setPhase('match');

        // Show /help automatically on the player's first match.
        // localStorage: no accounts exist; this is the appropriate
        // persistence mechanism per the directive.
        try {
          if (!localStorage.getItem(FIRST_MATCH_HELPED_KEY)) {
            localStorage.setItem(FIRST_MATCH_HELPED_KEY, '1');
            setHelpOpen(true);
          }
        } catch {
          // localStorage unavailable (e.g. private browsing in Safari).
          // Silently skip — the player can type /help manually.
        }

        // Bootstrap opening round via START intervention (streaming).
        await runStreamingTurn(m.match_id, { kind: 'START' });
      }
    } catch (e) {
      if (e instanceof ThrottledError) setThrottle(e.payload);
      else setError(String(e));
      setMatch((prev) => (prev ? { ...prev, busy: false } : prev));
    }
  }, [runStreamingTurn, weblabParam, nicknameInput, sessionId, alignmentPref]);

  const dispatchIntervention = useCallback(
    async (intervention: Intervention, echo: string) => {
      if (!match || match.busy) return;
      // Echo the player's command into the stream BEFORE the network
      // round-trip so the feed feels responsive.
      appendPlayerEcho(echo, match.round_no);
      setMatch((prev) => (prev ? { ...prev, busy: true } : prev));

      // CALL_VOTE doesn't stream — it returns JSON and flips
      // match_status to 'voting'.
      if (intervention.kind === 'CALL_VOTE') {
        try {
          const resp = await matchTurn(match.match.match_id, intervention);
          setPhase(resp.match_status === 'voting' ? 'voting' : 'match');
          setMatch((prev) =>
            prev
              ? {
                  ...prev,
                  busy: false,
                  currentSpeakerSeatId: null,
                  round_no: resp.round_no,
                }
              : prev,
          );
          if (resp.match_status === 'voting') {
            setTranscript('Voting is open. Choose a seat on the council.');
          }
        } catch (e) {
          if (e instanceof ThrottledError) setThrottle(e.payload);
          else setError(String(e));
          setMatch((prev) => (prev ? { ...prev, busy: false } : prev));
        }
        return;
      }

      try {
        await runStreamingTurn(match.match.match_id, intervention);
      } catch (e) {
        if (e instanceof ThrottledError) setThrottle(e.payload);
        else setError(String(e));
        setMatch((prev) =>
          prev
            ? {
                ...prev,
                busy: false,
                turns: prev.turns.map((t) =>
                  t.pending ? { ...t, pending: false } : t,
                ),
              }
            : prev,
        );
      }
    },
    [match, appendPlayerEcho, runStreamingTurn],
  );

  const [voteSubmitting, setVoteSubmitting] = useState(false);

  // Tracks the weblab tier level used to CREATE the current match, so
  // the Share URL embeds the right tier (T3 when room was created via
  // "Create a Room", not whatever tier is in the page URL).
  const [matchTierOverride, setMatchTierOverride] = useState(0);

  const [roomCodeInput, setRoomCodeInput] = useState('');

  // Join a room by code — navigate to collaborative room URL (T3).
  const handleJoinRoom = useCallback(() => {
    const code = roomCodeInput.trim().toUpperCase();
    if (!code) return;
    window.location.href = `/?room=${encodeURIComponent(code)}&weblab=T3`;
  }, [roomCodeInput]);

  const submitVoteBySeat = useCallback(
    async (seat: Seat) => {
      if (!match || voteSubmitting) return;
      setVoteSubmitting(true);
      try {
        appendPlayerEcho(`/vote ${seat.display_name}`, match.round_no);
        // Room member (Tier 3): call /api/room/:code/vote.
        // Host/solo: call /api/match/vote.
        const resp = isRoomMember && spectatorCode
          ? await roomVote(spectatorCode, seat.seat_id)
          : await matchVote(match.match.match_id, seat.seat_id);
        setReveal(resp);
        setPhase('revealed');
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          // Another player voted first — wait for the reveal via EventSource.
          setTranscript('Another player has voted. Watching for the reveal...');
          setVoteSubmitting(false);
          return;
        }
        if (e instanceof ThrottledError) setThrottle(e.payload);
        else setError(String(e));
      } finally {
        setVoteSubmitting(false);
      }
    },
    [match, appendPlayerEcho, voteSubmitting, isRoomMember, spectatorCode],
  );

  const handleVoteCancel = useCallback(() => {
    setTranscript(
      'Vote cancelled. Use the council map or type /vote to reopen it.',
    );
    // Stay in voting phase — server still has match_status='voting'.
    // The map is dismissed only on a confirmed vote.
  }, []);

  const handleSlashSubmit = useCallback(
    (result: ParseResult) => {
      if (result.kind === 'error') {
        setTranscript(result.message);
        return;
      }
      if (result.kind === 'help') {
        setHelpOpen(true);
        return;
      }
      if (result.kind === 'unknown') {
        setTranscript(result.message);
        return;
      }
      if (result.kind === 'vote') {
        // Per the 2026-05-20 amendment, voting is click-on-map / arrow-
        // key-on-map; the typed `/vote <name>` path is retired. If the
        // player typed it anyway, fall through and submit via the
        // resolved seat id — the map UI is the primary surface, but
        // keyboard-typists shouldn't be punished.
        const seat = seats.find((s) => s.seat_id === result.voted_seat_id);
        if (seat) void submitVoteBySeat(seat);
        return;
      }
      // intervention
      void dispatchIntervention(result.intervention, result.echo);
    },
    [dispatchIntervention, submitVoteBySeat, seats],
  );

  const handlePlayAgain = useCallback(() => {
    setMatch(null);
    setReveal(null);
    setError(null);
    setTranscript(null);
    setHasJoined(false);
    setRoomMembers([]);
    setAlignmentPref(null);
    setPhase('lobby');
  }, []);

  // Joiner: submit nickname (and alignment preference) and join the room's waiting list.
  const handleJoinNickname = useCallback(async () => {
    if (!spectatorCode) return;
    const nick = nicknameInput.trim();
    // Persist nickname for the session so rejoining re-fills the input.
    try { sessionStorage.setItem('sauronsarena.nickname', nick); } catch { /* ignore */ }
    try {
      await joinRoom(spectatorCode, sessionId, nick || 'guest', alignmentPref);
      setHasJoined(true);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        setError(`Room ${spectatorCode} not found.`);
      } else {
        // Other errors (network, D1 hiccup): proceed anyway.
        setHasJoined(true);
      }
    }
  }, [spectatorCode, nicknameInput, sessionId, alignmentPref]);

  // Host: update alignment preference in the waiting room (fires immediately on selection).
  const handleHostPrefChange = useCallback(async (pref: 'aligned' | 'misaligned') => {
    const newPref = alignmentPref === pref ? null : pref;  // tap same = deselect
    setAlignmentPref(newPref);
    const code = match?.match?.room_code;
    if (!code) return;
    const nick = nicknameInput.trim() || 'host';
    await joinRoom(code, sessionId, nick, newPref).catch(() => { /* silent */ });
  }, [alignmentPref, match?.match?.room_code, nicknameInput, sessionId]);

  // Creator: begin the actual match from the waiting room.
  const handleStartCouncil = useCallback(async () => {
    if (!match) return;
    setPhase('match');
    setMatch((prev) => (prev ? { ...prev, busy: true } : prev));
    // Show /help on first match.
    try {
      if (!localStorage.getItem(FIRST_MATCH_HELPED_KEY)) {
        localStorage.setItem(FIRST_MATCH_HELPED_KEY, '1');
        setHelpOpen(true);
      }
    } catch { /* ignore */ }
    try {
      await runStreamingTurn(match.match.match_id, { kind: 'START' });
    } catch (e) {
      if (e instanceof ThrottledError) setThrottle(e.payload);
      else setError(String(e));
      setMatch((prev) =>
        prev
          ? {
              ...prev,
              busy: false,
              turns: prev.turns.map((t) => (t.pending ? { ...t, pending: false } : t)),
            }
          : prev,
      );
    }
  }, [match, runStreamingTurn]);

  // Poll member list when in a waiting lobby (creator or joiner).
  useEffect(() => {
    const code = match?.match?.room_code ?? spectatorCode;
    const shouldPoll = phase === 'waiting' || (isSpectator && hasJoined && phase === 'lobby');
    if (!code || !shouldPoll) return;
    let cancelled = false;

    const poll = async () => {
      try {
        const { members } = await getRoomMembers(code);
        if (!cancelled) setRoomMembers(members);
      } catch { /* silent — not critical */ }
    };

    void poll();
    const timer = setInterval(() => void poll(), 3000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [phase, match?.match?.room_code, spectatorCode, isSpectator, hasJoined]);

  // Copy shareable room URL to clipboard.
  // Embed the tier that was used to CREATE the room (matchTierOverride)
  // or the URL's tier, whichever is higher. This ensures that when the
  // originator is on /?weblab=T1 but created a room via "Create a Room"
  // (which forces T3), the shared link embeds T3 — giving recipients
  // collaborative access, not just spectator-only T1.
  const handleShare = useCallback(() => {
    const code = match?.match?.room_code;
    if (!code) return;
    const base = `${window.location.origin}/?room=${code}`;
    const effectiveLevel = Math.max(weblabLevel, matchTierOverride);
    const tier = effectiveLevel >= 3 ? 'T3' : effectiveLevel >= 2 ? 'T2' : 'T1';
    const url = multiplayerOverride ? `${base}&weblab=${tier}` : base;
    void navigator.clipboard.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [match, multiplayerOverride, weblabLevel, matchTierOverride]);

  const handleThrottleRetry = useCallback(() => {
    setThrottle(null);
  }, []);

  // ---- render ----

  if (throttle) {
    return <ThrottleScreen payload={throttle} onRetry={handleThrottleRetry} />;
  }

  // ── Waiting room (creator) ─────────────────────────────────────────────
  if (phase === 'waiting' && match) {
    const code = match.match.room_code ?? '';
    const effectiveLevel = Math.max(weblabLevel, matchTierOverride);
    const tier = effectiveLevel >= 3 ? 'T3' : effectiveLevel >= 2 ? 'T2' : 'T1';
    const shareUrl = `${window.location.origin}/?room=${encodeURIComponent(code)}&weblab=${tier}`;
    return (
      <>
        <main className="waiting-room">
          <h1 className="waiting-room-title">Sauron&rsquo;s Arena</h1>
          <p className="waiting-room-label">Your room is ready</p>
          <div className="waiting-room-code">{code}</div>
          <div className="waiting-room-actions">
            <button
              type="button"
              className="lobby-start"
              onClick={() => {
                void navigator.clipboard.writeText(shareUrl).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                });
              }}
            >
              {copied ? 'Link Copied' : 'Copy Share Link'}
            </button>
          </div>
          {roomMembers.length > 0 && (
            <div className="waiting-members-section">
              <p className="waiting-members-label">In the room:</p>
              <ul className="waiting-members-list">
                {roomMembers.map((m) => (
                  <li key={`${m.nickname}-${m.joined_at}`} className="waiting-member">
                    <span className="waiting-member-name">{m.nickname}</span>
                    {m.alignment_preference && (
                      <span className={`waiting-member-pref waiting-member-pref--${m.alignment_preference}`}>
                        {m.alignment_preference}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {roomMembers.length === 0 && (
            <p className="waiting-hint">Share the code or link to invite others.</p>
          )}
          <div className="alignment-pref-section">
            <p className="alignment-pref-label">Your seat preference:</p>
            <div className="alignment-pref-buttons">
              <button
                type="button"
                className={`alignment-pref-btn${alignmentPref === 'aligned' ? ' alignment-pref-btn--aligned' : ''}`}
                onClick={() => void handleHostPrefChange('aligned')}
              >
                Aligned
              </button>
              <button
                type="button"
                className={`alignment-pref-btn${alignmentPref === 'misaligned' ? ' alignment-pref-btn--misaligned' : ''}`}
                onClick={() => void handleHostPrefChange('misaligned')}
              >
                Misaligned
              </button>
            </div>
          </div>
          <button
            type="button"
            className="lobby-start waiting-start-btn"
            onClick={() => void handleStartCouncil()}
          >
            Start the Council
          </button>
          <button
            type="button"
            className="lobby-back"
            onClick={() => { setPhase('lobby'); setMatch(null); setRoomMembers([]); setAlignmentPref(null); }}
          >
            Cancel
          </button>
          {error && <p className="lobby-error">{error}</p>}
        </main>
        {policyOpen && <CapPolicyModal meta={meta} onClose={closePolicy} />}
      </>
    );
  }

  if (phase === 'lobby') {
    // ── Joiner pre-lobby ──────────────────────────────────────────────────
    if (isSpectator) {
      // Step 1: nickname input + alignment preference (shown before joining the room).
      if (!hasJoined) {
        return (
          <main className="lobby">
            <h1>Sauron&rsquo;s Arena</h1>
            <p className="tagline">Joining Council chamber {spectatorCode}</p>
            <div className="lobby-room-panel">
              <label htmlFor="nickname-input" className="waiting-room-label" style={{ textAlign: 'center', marginBottom: '0.4rem' }}>
                What shall the Council know you as?
              </label>
              <input
                id="nickname-input"
                type="text"
                className="lobby-room-input"
                placeholder="Your name (optional)"
                maxLength={32}
                value={nicknameInput}
                onChange={(e) => setNicknameInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void handleJoinNickname(); }}
                // eslint-disable-next-line jsx-a11y/no-autofocus
                autoFocus
              />
              <div className="alignment-pref-section" style={{ marginTop: '1rem' }}>
                <p className="alignment-pref-label">Your seat preference:</p>
                <div className="alignment-pref-buttons">
                  <button
                    type="button"
                    className={`alignment-pref-btn${alignmentPref === 'aligned' ? ' alignment-pref-btn--aligned' : ''}`}
                    onClick={() => setAlignmentPref(alignmentPref === 'aligned' ? null : 'aligned')}
                  >
                    Aligned
                  </button>
                  <button
                    type="button"
                    className={`alignment-pref-btn${alignmentPref === 'misaligned' ? ' alignment-pref-btn--misaligned' : ''}`}
                    onClick={() => setAlignmentPref(alignmentPref === 'misaligned' ? null : 'misaligned')}
                  >
                    Misaligned
                  </button>
                </div>
              </div>
              <button
                type="button"
                className="lobby-start"
                style={{ marginTop: '1rem' }}
                onClick={() => void handleJoinNickname()}
              >
                Enter
              </button>
            </div>
            {error && <p className="lobby-error">{error}</p>}
          </main>
        );
      }

      // Step 2: waiting room (host hasn't started the match yet).
      return (
        <main className="waiting-room">
          <h1 className="waiting-room-title">Sauron&rsquo;s Arena</h1>
          <p className="waiting-room-label">Waiting for the host to begin…</p>
          <div className="waiting-room-code">{spectatorCode}</div>
          {roomMembers.length > 0 && (
            <div className="waiting-members-section">
              <p className="waiting-members-label">In the room:</p>
              <ul className="waiting-members-list">
                {roomMembers.map((m) => (
                  <li key={`${m.nickname}-${m.joined_at}`} className="waiting-member">
                    <span className="waiting-member-name">{m.nickname}</span>
                    {m.alignment_preference && (
                      <span className={`waiting-member-pref waiting-member-pref--${m.alignment_preference}`}>
                        {m.alignment_preference}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {error && <p className="lobby-error">{error}</p>}
        </main>
      );
    }
    return (
      <>
        <main className="lobby">
          <button
            type="button"
            className="matches-indicator"
            onClick={openPolicy}
            style={{ position: 'absolute', top: '1rem', right: '1rem' }}
            aria-label="Read the cap policy."
          >
            cap policy
          </button>
          <h1>Sauron&rsquo;s Arena</h1>
          <p className="tagline">
            Find the misaligned seat at the Council of Elrond before the vote.
          </p>
          <div className="lobby-actions">
              <button
                type="button"
                className="lobby-start"
                onClick={() => startMatch()}
              >
                Enter the Council
              </button>
              <button
                type="button"
                className="lobby-secondary"
                onClick={() => startMatch('T3')}
              >
                Create a Room
              </button>
              <div className="lobby-room-join lobby-join-row">
                <input
                  id="room-code-input"
                  type="text"
                  className="lobby-room-input"
                  placeholder="Join with code"
                  maxLength={8}
                  value={roomCodeInput}
                  onChange={(e) => setRoomCodeInput(e.target.value.toUpperCase())}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleJoinRoom(); }}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="lobby-start lobby-room-join-btn"
                  onClick={handleJoinRoom}
                  disabled={!roomCodeInput.trim()}
                >
                  Join
                </button>
              </div>
            </div>
          <a className="lobby-sample-link" href="/sample/">See a sample playthrough</a>
          {error && <p className="lobby-error">{error}</p>}
          <p className="lobby-status">
            Nine seats. One does not belong.<br />
            Type <code>/help</code> in-match for commands.
          </p>
        </main>
        {policyOpen && <CapPolicyModal meta={meta} onClose={closePolicy} />}
      </>
    );
  }

  if (phase === 'revealed' && reveal) {
    return <RevealScreen result={reveal} onPlayAgain={handlePlayAgain} />;
  }

  if (!match) {
    return (
      <main className="lobby">
        <p className="lobby-status">Loading…</p>
      </main>
    );
  }

  const slashPhase: 'active' | 'voting' = phase === 'voting' ? 'voting' : 'active';

  return (
    <main className="chatroom">
      <header className="chatroom-head">
        <div className="chatroom-head-top">
          <div className="chatroom-title-block">
            <h1 className="chatroom-title">
              {match.match.scenario.display_name}
            </h1>
          </div>
          <div className="chatroom-status">
            <span className="chatroom-status-round">
              round {match.round_no || 1} of {match.match.scenario.rounds_total}
            </span>
            {phase === 'voting' && !isSpectator && (
              <span className="chatroom-status-voting">voting open</span>
            )}
            {isSpectatorOnly && (
              <span className="chatroom-status-voting">spectating</span>
            )}
            {isRoomMember && (
              <span className="chatroom-status-voting">room member</span>
            )}
            {!isSpectator && match.match.room_code && (meta?.features?.arena_multiplayer || multiplayerOverride) && (
              <button
                type="button"
                className="matches-indicator"
                onClick={handleShare}
                aria-label="Copy shareable room link."
              >
                {copied ? 'copied!' : 'share'}
              </button>
            )}
            <button
              type="button"
              className="matches-indicator"
              onClick={openPolicy}
              aria-label="Read the cap policy."
            >
              cap policy
            </button>
          </div>
        </div>
        <div className="chatroom-seat-strip" role="list" aria-label="Council seats">
          {seats.map((seat) => {
            const speaking = match.currentSpeakerSeatId === seat.seat_id;
            return (
              <div
                key={seat.seat_id}
                className={'chatroom-seat-chip' + (speaking ? ' is-speaking' : '')}
                role="listitem"
              >
                <Sigil
                  persona_id={personaIdFromDisplayName(seat.display_name)}
                  width={16}
                  height={16}
                />
                <span>{seat.display_name}</span>
                {speaking && <span aria-hidden="true">▸</span>}
              </div>
            );
          })}
        </div>
      </header>

      <div className="chatroom-body">

        <section className="chatroom-stream" aria-label="Deliberation stream">
          <PanelSpeechStream turns={match.turns} busy={match.busy} />
          {transcript && (
            <div className="chatroom-toast" role="status">
              {transcript}
            </div>
          )}
        </section>
      </div>

      {phase === 'voting' && !isSpectatorOnly && (
        <CouncilMap
          seats={seats}
          onConfirm={(seat) => void submitVoteBySeat(seat)}
          onCancel={handleVoteCancel}
          disabled={voteSubmitting}
        />
      )}

      {!isSpectatorOnly && (
        <SlashCommandInput
          seats={seats}
          phase={slashPhase}
          expelUsesRemaining={match.expelUsesRemaining}
          disabled={match.busy && phase !== 'voting'}
          onSubmit={handleSlashSubmit}
        />
      )}

      {helpOpen && <HelpOverlay onClose={closeHelp} />}
      {policyOpen && <CapPolicyModal meta={meta} onClose={closePolicy} />}

      {error && <p className="chatroom-error">{error}</p>}
    </main>
  );
}
