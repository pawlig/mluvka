import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChatMessage as MessageBody } from "./ChatMessage";
import { ImageComposer } from "./ImageComposer";
import { isFileUrl } from "./files";
import {
  applyCorrection,
  editable,
  formatCorrection,
  parseCorrection,
} from "./oprava";
import { useSharing } from "./sdileni/controller";
import { SharingArea, SharingControls, ScreenIcon, MluvkaIcon } from "./sdileni/Sdileni";
import { AudioEngine } from "./audio";
import { isNative, NativeAudioEngine, NativeSocket } from "./native";
import { audioDiagnostics, audioWebsocket } from "./audio-diagnostics";
import {
  Avatar,
  ColorContext,
  colorKey,
  userPalette,
  type UserColors,
} from "./colors";
import { reconnectDelay } from "./reconnect";
import { Icon } from "./Icon";
import { Vlna } from "./Vlna";
import { HudebniLista, receiveMusic, resetMusic } from "./hudba/HudebniLista";
import {
  InviteDialog,
  InvitationDetails,
  PasteInvitation,
  decodeInvitation,
  encodeInvitation,
  invitationLogin,
  readInvitation,
} from "./invitations";
import {
  UnreadBadge,
  useNotifications,
  readNotificationTarget,
  type NotificationTarget,
} from "./notifications";

import { Install, useServiceWorker } from "./pwa";
import {
  loadSettings,
  load,
  save,
  type Channel,
  type ChatMessage,
  type Client,
  type Login,
  type Peer,
  type RoomState,
  type Settings,
} from "./types";

const incomingInvitation = readInvitation();
const incomingNotification = readNotificationTarget();

const blankLogin: Login = {
  nickname: "",
  server: "",
  password: "",
  channel: "",
  channel_password: "",
  remember: true,
  passwords: true,
  auto: true,
};
const modeNames = {
  ptt: "Push-to-talk",
  vad: "Hlasová aktivace",
  always: "Pořád zapnuto",
};
type ThreadMessage = ChatMessage & { thread: string; edited?: boolean };
function Range({
  label,
  value,
  onChange,
  max = 2,
  step = 0.01,
  format,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  max?: number;
  step?: number;
  format?: string;
}) {
  return (
    <label className="range-label">
      <span>
        {label}
        <b>{format || `${Math.round(value * 100)} %`}</b>
      </span>
      <input
        aria-label={label}
        type="range"
        min="0"
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

export function App() {
  const [colors, setColors] = useState<UserColors>(() => load("colors", {}));
  useEffect(() => {
    save("colors", colors);
  }, [colors]);
  return (
    <ColorContext.Provider value={colors}>
      <AppContent colors={colors} setColors={setColors} />
    </ColorContext.Provider>
  );
}
function AppContent({
  colors,
  setColors,
}: {
  colors: UserColors;
  setColors: React.Dispatch<React.SetStateAction<UserColors>>;
}) {
  const [invitation, setInvitation] = useState(incomingInvitation.invitation);
  const [showInvite, setShowInvite] = useState(false);
  const watchInvite = useRef(incomingInvitation.invitation?.watch);
  const announced = useRef(new Map<number, number>());
  const [showPasteInvite, setShowPasteInvite] = useState(false);
  const [notificationTarget, setNotificationTarget] = useState<
    NotificationTarget | undefined
  >(incomingNotification);
  const [login, setLogin] = useState<Login>(() =>
    incomingInvitation.invitation
      ? invitationLogin(
          incomingInvitation.invitation,
          load<Login>("login", blankLogin).nickname,
        )
      : { ...blankLogin, ...load("login", {}) },
  );
  const [settings, setSettings] = useState<Settings>(loadSettings);

  const [peers, setPeers] = useState<Record<string, Peer>>(() =>
    load("peers", {}),
  );
  const [status, setStatus] = useState<"idle" | "connecting" | "connected">(
    "idle",
  );
  const [room, setRoom] = useState<RoomState>();
  const roomRef = useRef<RoomState | undefined>(undefined);
  const [error, setError] = useState(incomingInvitation.error || "");
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [inputUnavailable, setInputUnavailable] = useState(false);
  const [permissionHelp, setPermissionHelp] = useState(false);
  const [outputBlocked, setOutputBlocked] = useState(false);
  const [kicked, setKicked] = useState(false);
  const [restriction, setRestriction] = useState<{
    until: number;
    kind: "ban" | "cooldown";
  }>();
  const [clock, setClock] = useState(Date.now());
  const remaining = restriction
    ? Math.max(0, Math.ceil((restriction.until - clock) / 1000))
    : 0;
  const banActive = restriction?.kind === "ban" && remaining > 0;
  const countdown = `${Math.floor(remaining / 60)
    .toString()
    .padStart(2, "0")}:${(remaining % 60).toString().padStart(2, "0")}`;
  useEffect(() => {
    if (!restriction) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [restriction]);
  const foregroundGrace = useRef(0);
  const [autoStarting, setAutoStarting] = useState(false);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const phase = useRef("idle");
  const wanted = useRef(false);
  const lastLogin = useRef(login);
  const generation = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const retryCount = useRef(0);
  const retryAfter = useRef(0);
  const restarting = useRef(false);
  const lastMessage = useRef(0);
  const closeStale = useRef<(() => void) | undefined>(undefined);
  const pendingMove = useRef<{ channel: number; password: string } | undefined>(
    undefined,
  );
  const focusField = useRef("");
  const form = useRef<HTMLFormElement>(null);
  const longPress = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const touchStart = useRef<{ x: number; y: number } | undefined>(undefined);
  const sheetStart = useRef<number | undefined>(undefined);
  const [notice, setNoticeText] = useState("");
  const [noticeUser, setNoticeUser] = useState<Client>();
  function setNotice(message: string) {
    setNoticeText(message);
    setNoticeUser(undefined);
  }
  const queueNotice = useRef(false);
  const [talking, setTalking] = useState<Set<number>>(new Set());
  const [level, setLevel] = useState(0);
  const [selfTalking, setSelfTalking] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showIdentity, setShowIdentity] = useState(false);
  const [identityText, setIdentityText] = useState("");
  const [peerClient, setPeerClient] = useState<Client>();
  const [showColors, setShowColors] = useState(false);
  const knownUsers = useRef(new Map<number, Client>());
  function messageClient(message: ChatMessage): Client {
    const known = knownUsers.current.get(message.from);
    return (
      (known && (!message.uid || known.uid === message.uid)
        ? known
        : undefined) || {
        id: message.from,
        uid: message.uid || null,
        name: message.name,
        channel: 0,
        microphone: false,
        deafen: false,
        away: false,
      }
    );
  }
  useEffect(() => {
    setShowColors(false);
  }, [peerClient]);
  const [move, setMove] = useState<Channel>();
  const [movePassword, setMovePassword] = useState("");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [testing, setTesting] = useState(false);
  const [captureKey, setCaptureKey] = useState(false);
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const messagesRef = useRef<ThreadMessage[]>([]);
  // Vlastní odeslané zprávy, jejichž ozvěnu ze serveru nezobrazujeme.
  const pendingEchoes = useRef<{ thread: string; text: string; time: number }[]>(
    [],
  );
  const [editing, setEditing] = useState<ThreadMessage>();
  function updateMessages(change: (old: ThreadMessage[]) => ThreadMessage[]) {
    messagesRef.current = change(messagesRef.current);
    setMessages(messagesRef.current);
  }
  const [thread, setThread] = useState("channel");
  const [privateTabs, setPrivateTabs] = useState<Record<number, string>>({});
  const [text, setText] = useState("");
  const [uploadToken, setUploadToken] = useState("");
  const [mobile, setMobile] = useState("channels");
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const ws = useRef<WebSocket | NativeSocket | undefined>(undefined);
  const sharing = useSharing((data) => {
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(data));
  });
  const peersRef = useRef(peers);
  const settingsRef = useRef(settings);
  const levelTime = useRef(0);
  const chatEnd = useRef<HTMLDivElement>(null);
  const engine = useRef<AudioEngine | NativeAudioEngine | undefined>(undefined);
  const peerTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const peerSentAt = useRef(0);
  const send = (data: unknown) => {
    if (engine.current?.ready && ws.current?.readyState === WebSocket.OPEN)
      ws.current.send(JSON.stringify(data));
  };
  if (!engine.current)
    engine.current = new (isNative ? NativeAudioEngine : AudioEngine)(
      settings,
      (rms, active) => {
        if (performance.now() - levelTime.current > 80) {
          levelTime.current = performance.now();
          setLevel(rms);
          setSelfTalking(active);
        }
      },
      (data) => {
        if (
          engine.current?.ready &&
          ws.current?.readyState === WebSocket.OPEN &&
          ws.current.bufferedAmount < 1921 * 5
        ) {
          ws.current.send(data);
          window.__mluvkaStats.sentFrames++;
          engine.current?.recordSent(data.byteLength);
        }
      },
    );
  const audio = engine.current;
  const me = room?.clients.find((c) => c.id === room.self);
  const currentChannel = room?.channels.find((c) => c.id === me?.channel);
  const connected = status === "connected";
  useServiceWorker(status !== "idle" || retryAttempt > 0);
  audio.onBlocked = setAudioBlocked;
  audio.onInputUnavailable = setInputUnavailable;
  audio.onPermissionHelp = () => setPermissionHelp(true);
  audio.onOutputBlocked = setOutputBlocked;
  audio.onCodecFailure = () => closeStale.current?.();
  const currentThread =
    thread === "channel" ? `channel:${me?.channel}` : thread;
  const visibleMessages = messages.filter((m) => m.thread === currentThread);
  // Pruh úpravy zmenší log; upravovaná zpráva musí zůstat vidět.
  useEffect(() => {
    if (!editing) return;
    requestAnimationFrame(() =>
      document
        .querySelector(".message[data-editing]")
        ?.scrollIntoView({ block: "nearest" }),
    );
  }, [editing]);
  useEffect(() => {
    if (editing && editing.thread !== currentThread) {
      setEditing(undefined);
      setText("");
    }
  }, [currentThread]);
  // Po připojení z pozvánky s polem watch začni sledovat sdílení daného UID.
  useEffect(() => {
    const uid = watchInvite.current;
    if (!connected || !uid) return;
    watchInvite.current = undefined;
    sharing.controller.watchUid(uid);
    const timer = setTimeout(() => {
      if (!sharing.controller.state.watching) setNotice("Sdílení už skončilo");
    }, 15000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);
  // Oznámení sdílení do chatu kanálu pro nativní TS klienty: po potvrzeném
  // startu a při přepnutí kanálu, nejvýše jednou za 60 s na kanál.
  useEffect(() => {
    if (!sharing.state.sharing || !connected || !me || !room) return;
    const last = announced.current.get(me.channel) ?? 0;
    if (Date.now() - last < 60000) return;
    const credentials = lastLogin.current;
    if (!me.uid) return;
    announced.current.set(me.channel, Date.now());
    const link = encodeInvitation({
      v: 1,
      server: credentials.server,
      ...(room.name ? { name: room.name } : {}),
      ...(credentials.channel ? { channel: credentials.channel } : {}),
      watch: me.uid,
    });
    const text = `🖥 ${me.name} sdílí obrazovku v Mluvce — sledovat: ${link}`;
    send({ type: "chat", target: "channel", text });
    pendingEchoes.current.push({
      thread: `channel:${me.channel}`,
      text,
      time: Date.now(),
    });
    updateMessages((old) => [
      ...old.slice(-499),
      {
        target: "channel",
        thread: `channel:${me.channel}`,
        from: me.id,
        uid: me.uid || undefined,
        name: me.name,
        text,
        time: Date.now(),
      },
    ]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharing.state.sharing, me?.channel, connected]);

  const notifications = useNotifications(audio, settings, {
    thread: currentThread,
    channel: me?.channel,
    mobile,
    connected,
    server: login.server,
    title: connected
      ? `${room?.name} · ${currentChannel?.name || ""}`
      : undefined,
  });
  // Socket žije déle než render; příjem musí používat aktuální přepínače a konverzaci.
  const receiveNotification = useRef(notifications.receive);
  receiveNotification.current = notifications.receive;
  useEffect(() => {
    const message = (event: MessageEvent) => {
      if (event.data?.type === "OPEN_CONVERSATION")
        setNotificationTarget(event.data.target);
    };
    navigator.serviceWorker?.addEventListener("message", message);
    return () =>
      navigator.serviceWorker?.removeEventListener("message", message);
  }, []);
  useEffect(() => {
    if (!notificationTarget || !connected) return;
    const target = notificationTarget;
    setNotificationTarget(undefined);
    if (target.server !== lastLogin.current.server) {
      setNotice("Upozornění patří jinému serveru. Připojte se na něj ručně.");
      return;
    }
    if (!/^(server|channel:\d+|private:\d+)$/.test(target.thread)) return;
    if (target.thread.startsWith("private:"))
      setPrivateTabs((old) => ({
        ...old,
        [Number(target.thread.split(":")[1])]: target.name,
      }));
    if (target.thread.startsWith("channel:")) {
      const channel = room?.channels.find(
        (c) => c.id === Number(target.thread.split(":")[1]),
      );
      if (channel && channel.id !== me?.channel) join(channel);
    }
    setThread(target.thread.startsWith("channel:") ? "channel" : target.thread);
    setMobile("chat");
  }, [notificationTarget, connected]);
  function acceptInvitation(url: string) {
    try {
      const next = decodeInvitation(url);
      if (
        phase.current !== "idle" &&
        !window.confirm(`Odpojit se a připojit na ${next.name || next.server}?`)
      )
        return;
      if (phase.current !== "idle") disconnect();
      setInvitation(next);
      watchInvite.current = next.watch;
      setLogin(invitationLogin(next, login.nickname));
      setShowPasteInvite(false);
      setError("");
      setNotice("");
    } catch {
      setInvitation(undefined);
      setShowPasteInvite(false);
      setError("Pozvánka je neplatná nebo poškozená. Vyplňte připojení ručně.");
    }
  }
  useEffect(() => {
    const changed = () => {
      if (!location.hash.startsWith("#pozvanka")) return;
      const url = location.href;
      history.replaceState(null, "", location.pathname + location.search);
      acceptInvitation(url);
    };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, [login.nickname]);

  async function refreshDevices() {
    if (isNative) return;
    try {
      setDevices(await navigator.mediaDevices.enumerateDevices());
    } catch {
      /* Seznam je dostupný až po souhlasu s mikrofonem. */
    }
  }
  useEffect(() => {
    navigator.mediaDevices?.addEventListener("devicechange", refreshDevices);
    void refreshDevices();
    return () => {
      navigator.mediaDevices?.removeEventListener(
        "devicechange",
        refreshDevices,
      );
      wanted.current = false;
      ++generation.current;
      ws.current?.close();
      clearTimeout(retryTimer.current);
      clearTimeout(longPress.current);
      clearTimeout(peerTimer.current);
      void audio.close(true);
    };
  }, []);
  useEffect(() => {
    settingsRef.current = settings;
    save("settings", settings);
    void audio
      .update(settings)
      .catch(() =>
        setError(
          "Zvukové zařízení nelze přepnout. Zkontrolujte oprávnění nebo vyberte jiné zařízení.",
        ),
      );
  }, [settings]);
  useEffect(() => {
    send({
      type: "mute",
      microphone: settings.microphone || inputUnavailable,
      deafen: settings.deafen,
    });
  }, [settings.microphone, settings.deafen, inputUnavailable]);
  useEffect(() => {
    peersRef.current = peers;
    save("peers", peers);
  }, [peers]);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const resize = () =>
      document.documentElement.style.setProperty(
        "--app-height",
        `${viewport.height}px`,
      );
    resize();
    viewport.addEventListener("resize", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      document.documentElement.style.removeProperty("--app-height");
    };
  }, []);
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ block: "nearest" });
  }, [messages, thread]);
  useEffect(() => {
    const clear = () => {
      audio.ptt = false;
      setSelfTalking(false);
    };
    const down = (e: KeyboardEvent) => {
      if (captureKey) {
        if (e.code === "Escape") {
          setCaptureKey(false);
          return;
        }
        e.preventDefault();
        setSettings((s) => ({ ...s, key: e.code }));
        setCaptureKey(false);
        return;
      }
      if (
        e.code !== settingsRef.current.key ||
        e.repeat ||
        (e.target as HTMLElement).closest(
          'input,textarea,select,[contenteditable="true"]',
        )
      )
        return;
      if (settingsRef.current.mode === "ptt") {
        e.preventDefault();
        audio.ptt = true;
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === settingsRef.current.key) clear();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", clear);
    document.addEventListener("visibilitychange", clear);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", clear);
    };
  }, [captureKey]);

  function updateStatus(next: "idle" | "connecting" | "connected") {
    phase.current = next;
    if (next === "idle") setUploadToken("");
    setStatus(next);
  }
  function persistLogin(value: Login) {
    if (value.remember)
      save("login", {
        ...value,
        password: value.passwords ? value.password : "",
        channel_password: value.passwords ? value.channel_password : "",
      });
    else localStorage.removeItem("mluvka.login");
  }
  useEffect(() => {
    if (!invitation) persistLogin(login);
  }, [login, invitation]);
  function scheduleRetry() {
    if (!wanted.current) return;
    clearTimeout(retryTimer.current);
    const attempt = ++retryCount.current;
    setRetryAttempt(attempt);
    const delay = Math.max(
      retryAfter.current - Date.now(),
      reconnectDelay(attempt),
    );
    retryAfter.current = Date.now() + delay;
    retryTimer.current = setTimeout(
      () => void openConnection(lastLogin.current),
      delay,
    );
  }
  function tryNow() {
    if (!wanted.current || phase.current !== "idle") return;
    clearTimeout(retryTimer.current);
    if (Date.now() < retryAfter.current) {
      retryTimer.current = setTimeout(tryNow, retryAfter.current - Date.now());
      return;
    }
    void openConnection(lastLogin.current);
  }
  function connect(e?: FormEvent) {
    e?.preventDefault();
    if (
      phase.current !== "idle" ||
      (restriction?.kind === "ban" && restriction.until > Date.now())
    )
      return;
    setRestriction(undefined);
    wanted.current = true;
    setKicked(false);
    setAutoStarting(false);
    try {
      sessionStorage.removeItem("mluvka.manual-disconnect");
    } catch {
      /* Úložiště může být zakázané. */
    }
    retryCount.current = 0;
    setRetryAttempt(0);
    lastLogin.current = login;
    persistLogin(login);
    void openConnection(login);
  }
  async function openConnection(credentials: Login) {
    if (!wanted.current || phase.current !== "idle") return;
    const token = ++generation.current;
    setUploadToken("");
    audio.ready = false;
    audio.negotiate("pcm");
    audio.ptt = false;
    setError("");
    setNotice("");
    updateStatus("connecting");
    audio.setCallActive(true);
    updateMessages(() => []);
    pendingEchoes.current = [];
    setEditing(undefined);
    knownUsers.current.clear();
    setPrivateTabs({});
    setThread("channel");
    setTalking(new Set());
    setTesting(false);
    audio.test(false);
    // resume() bez gesta může zůstat pending. TS připojení na něj nečeká.
    void audio
      .start()
      .then(refreshDevices)
      .catch(() => {
        if (token === generation.current && wanted.current)
          setError("Zvuk se nepodařilo spustit. Zkuste připojení znovu.");
      });
    await audio.prepareTransport();
    if (token !== generation.current || !wanted.current) return;
    const socket = new (isNative ? NativeSocket : WebSocket)(
      `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`,
    );
    ws.current = socket;
    socket.binaryType = "arraybuffer";
    lastMessage.current = Date.now();
    const opened = Date.now();
    let lastPing = 0;
    let lastHeartbeat = Date.now();
    const heartbeat = setInterval(() => {
      if (ws.current !== socket) return;
      const now = Date.now();
      // Pozastavené JS nemohlo převzít čekající WS události. Po probuzení jim
      // necháme celý heartbeat interval, místo okamžitého zrušení živého hovoru.
      if (now - lastHeartbeat > 5000) foregroundGrace.current = now + 5000;
      lastHeartbeat = now;
      if (
        socket.readyState === WebSocket.OPEN &&
        phase.current === "connected" &&
        Date.now() - lastPing >= 10000
      ) {
        socket.send(JSON.stringify({ type: "ping" }));
        lastPing = Date.now();
      }
      if (
        (!document.hidden &&
          now >= foregroundGrace.current &&
          now - lastMessage.current >= 20000) ||
        (phase.current === "connecting" &&
          now - lastMessage.current > 40000 &&
          now - opened > 40000)
      ) {
        socket.close();
        // close event při mrtvé síti nemusí dorazit; relaci zneplatníme hned.
        closed();
      }
    }, 1000);
    socket.onopen = () => {
      if (ws.current !== socket) return;
      audioWebsocket(socket.extensions);
      socket.send(
        JSON.stringify({
          type: "connect",
          ...credentials,
          identity: load<string | null>("identity", null),
          audio: audio.transportOffer(),
          microphone: settingsRef.current.microphone || audio.inputUnavailable,
          deafen: settingsRef.current.deafen,
        }),
      );
    };
    socket.onmessage = ({ data }: { data: string | ArrayBuffer }) => {
      if (ws.current !== socket) return;
      lastMessage.current = Date.now();
      if (data instanceof ArrayBuffer) {
        audio.receive(data);
        return;
      }
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        setError("Server poslal neplatnou odpověď.");
        socket.close();
        return;
      }
      sharing.controller.receive(msg);
      if (msg.type === "hello") {
        audio.negotiate(msg.audio?.codec);
        resetMusic();
      }
      if (msg.type === "upload_token") setUploadToken(msg.token);
      if (msg.type === "music") receiveMusic(msg);

      if (msg.type === "identity") {
        save("identity", msg.identity);
        window.__mluvkaStats.uid = msg.uid;
      }
      if (msg.type === "error") {
        setError(msg.message);
        if (msg.code === "flood") {
          // Délka vlastní ochranné pauzy backendu, nikoli odhad konce TS banu.
          const seconds = Number.isFinite(msg.cooldown_seconds)
            ? msg.cooldown_seconds
            : 120;
          const until = Date.now() + seconds * 1000;
          retryAfter.current = until;
          setRestriction({ until, kind: "cooldown" });
        }
        if (msg.code === "banned") {
          const until = Date.now() + msg.ban_seconds * 1000;
          if (Number.isSafeInteger(until) && msg.ban_seconds >= 0)
            setRestriction({ until, kind: "ban" });
          else setRestriction(undefined);
        }
        if (
          msg.fatal !== false &&
          (msg.retryable === false ||
            [
              "bad_password",
              "banned",
              "not_allowed",
              "invalid",
              "kicked",
            ].includes(msg.code))
        ) {
          wanted.current = false;
          if (msg.code === "kicked" || msg.code === "banned") {
            setKicked(true);
            try {
              sessionStorage.setItem("mluvka.manual-disconnect", "1");
            } catch {
              /* Bez úložiště. */
            }
          }
          clearTimeout(retryTimer.current);
          setRetryAttempt(0);
          focusField.current = [
            "password",
            "channel_password",
            "nickname",
            "server",
          ].includes(msg.field)
            ? msg.field
            : "server";
        }
        if (msg.fatal === false) pendingMove.current = undefined;
      }
      if (msg.type === "notice") {
        queueNotice.current = msg.code === "connect_queue";
        setNoticeUser(undefined);
        setNotice(msg.message);
        if (msg.code === "server_restart") {
          restarting.current = true;
          retryCount.current = 0;

          setError("");
        }
        if (msg.code === "session_replaced") {
          wanted.current = false;
          clearTimeout(retryTimer.current);
          setRetryAttempt(0);
        }
      }
      if (msg.type === "state") {
        if (queueNotice.current) {
          setNotice("");
          queueNotice.current = false;
        }
        restarting.current = false;
        retryAfter.current = 0;
        setRestriction(undefined);
        audio.ready = true;
        const next = msg as RoomState;
        const prev = roomRef.current;
        if (prev) {
          const prevMe = prev.clients.find((c) => c.id === prev.self);
          const nextMe = next.clients.find((c) => c.id === next.self);
          if (prevMe?.channel === nextMe?.channel) {
            const before = prev.clients
              .filter(
                (c) => c.channel === prevMe?.channel && c.id !== prev.self,
              )
              .map((c) => c.id);
            const after = next.clients
              .filter(
                (c) => c.channel === nextMe?.channel && c.id !== next.self,
              )
              .map((c) => c.id);
            if (after.some((id) => !before.includes(id))) audio.beep(true);
            if (before.some((id) => !after.includes(id))) audio.beep(false);
          }
        } else {
          send({
            type: "mute",
            microphone:
              settingsRef.current.microphone || audio.inputUnavailable,
            deafen: settingsRef.current.deafen,
          });
          for (const [uid, p] of Object.entries(peersRef.current))
            send({ type: "peer", uid, ...p });
        }
        for (const client of next.clients)
          knownUsers.current.set(client.id, client);
        const self = next.clients.find((c) => c.id === next.self);
        const previousChannel = prev?.clients.find(
          (c) => c.id === prev.self,
        )?.channel;
        if (self && (!prev || previousChannel !== self.channel)) {
          const path: string[] = [];
          let id = self.channel;
          const seen = new Set<number>();
          while (id && !seen.has(id)) {
            seen.add(id);
            const channel = next.channels.find((c) => c.id === id);
            if (!channel) break;
            path.unshift(channel.name);
            id = channel.parent;
          }
          const channelPath = path.join("/");
          const password =
            pendingMove.current?.channel === self.channel
              ? pendingMove.current.password
              : channelPath === credentials.channel
                ? credentials.channel_password
                : channelPath === lastLogin.current.channel
                  ? lastLogin.current.channel_password
                  : "";
          lastLogin.current = {
            ...lastLogin.current,
            channel: channelPath,
            channel_password: password,
          };
          setLogin(lastLogin.current);
          persistLogin(lastLogin.current);
          pendingMove.current = undefined;
        }
        roomRef.current = next;
        setRoom(next);
        updateStatus("connected");
        setInvitation(undefined);
        retryCount.current = 0;
        setRetryAttempt(0);
        setError("");
        audio.checkState();
      }
      if (msg.type === "talking")
        setTalking((old) => {
          const next = new Set(old);
          if (msg.active) next.add(msg.client);
          else next.delete(msg.client);
          return next;
        });
      if (msg.type === "poke") {
        setNotice(`Šťouchnutí od ${msg.name}: ${msg.text}`);
        setNoticeUser(
          messageClient({
            ...msg,
            uid: msg.uid || knownUsers.current.get(msg.from)?.uid,
          }),
        );
        if (msg.from !== roomRef.current?.self)
          receiveNotification.current(
            "poke",
            {
              thread: `private:${msg.from}`,
              name: msg.name,
              server: credentials.server,
            },
            msg.text,
          );
      }
      if (msg.type === "chat") {
        const self = roomRef.current?.self;
        const peer = msg.from === self ? msg.client : msg.from;
        const key =
          msg.target === "private"
            ? `private:${peer}`
            : msg.target === "channel"
              ? `channel:${roomRef.current?.clients.find((c) => c.id === self)?.channel}`
              : "server";
        const uid = msg.uid || knownUsers.current.get(msg.from)?.uid;
        const correction = parseCorrection(msg.text);
        const corrected = correction
          ? applyCorrection(
              messagesRef.current,
              correction,
              { from: msg.from, uid },
              key,
            )
          : null;
        if (msg.from !== self && !corrected)
          receiveNotification.current(
            msg.target,
            {
              thread: key,
              name: msg.name,
              server: credentials.server,
            },
            msg.text,
            msg.target === "channel"
              ? roomRef.current?.channels.find(
                  (c) =>
                    c.id ===
                    roomRef.current?.clients.find((c) => c.id === self)
                      ?.channel,
                )?.name
              : msg.target === "server"
                ? roomRef.current?.name
                : undefined,
          );
        if (msg.target === "private")
          setPrivateTabs((old) => ({
            ...old,
            [peer]:
              msg.from === self ? old[peer] || "Soukromá zpráva" : msg.name,
          }));
        if (msg.from === self) {
          const now = Date.now();
          pendingEchoes.current = pendingEchoes.current.filter(
            (e) => now - e.time < 60000,
          );
          const index = pendingEchoes.current.findIndex(
            (e) => e.thread === key && e.text === msg.text,
          );
          if (index >= 0) {
            pendingEchoes.current.splice(index, 1);
            return;
          }
        }
        if (corrected) {
          updateMessages(() => corrected);
          return;
        }
        updateMessages((old) => [
          ...old.slice(-499),
          { ...msg, uid, thread: key, time: Date.now() },
        ]);
      }
    };
    socket.onerror = () => {
      /* onclose řídí opakování; neduplikuje chyby konzole. */
    };
    function closed() {
      clearInterval(heartbeat);
      if (ws.current !== socket) return;
      sharing.controller.disconnected();
      ws.current = undefined;
      audio.ready = false;
      audio.ptt = false;
      audio.node?.port.postMessage({ flush: true });
      updateStatus("idle");
      setRoom(undefined);
      roomRef.current = undefined;
      setSelfTalking(false);
      if (wanted.current) scheduleRetry();
      else {
        setAutoStarting(false);
        void audio.close();
        if (focusField.current)
          setTimeout(() => {
            const field = form.current?.querySelector<HTMLInputElement>(
              `[name="${focusField.current}"]`,
            );
            let parent = field?.parentElement;
            while (parent && parent !== form.current) {
              if (parent instanceof HTMLDetailsElement) parent.open = true;
              parent = parent.parentElement;
            }
            field?.focus();
          }, 0);
      }
    }
    socket.onclose = closed;
    closeStale.current = () => {
      socket.close();
      closed();
    };
  }
  function disconnect() {
    sharing.controller.disconnected(true);
    wanted.current = false;
    setAutoStarting(false);
    ++generation.current;
    clearTimeout(retryTimer.current);
    retryCount.current = 0;
    setRetryAttempt(0);
    try {
      sessionStorage.setItem("mluvka.manual-disconnect", "1");
    } catch {
      /* Úložiště může být zakázané. */
    }
    send({ type: "disconnect" });
    const socket = ws.current;
    ws.current = undefined;
    socket?.close();
    audio.ready = false;
    void audio.close();
    updateStatus("idle");
    setRoom(undefined);
    roomRef.current = undefined;
    setSelfTalking(false);
    setNotice("Byli jste odpojeni. Můžete se připojit znovu.");
  }
  useEffect(() => {
    const timer = setTimeout(() => {
      let suppressed = false;
      try {
        suppressed = sessionStorage.getItem("mluvka.manual-disconnect") === "1";
      } catch {
        /* Bez úložiště. */
      }
      if (
        !incomingInvitation.invitation &&
        !incomingInvitation.error &&
        login.remember &&
        login.auto &&
        login.server &&
        login.nickname &&
        !suppressed
      ) {
        wanted.current = true;
        setAutoStarting(true);
        void openConnection(login);
      }
    }, 0);
    const visible = () => {
      if (document.visibilityState !== "visible") return;
      void audio.recover();
      if (isNative) {
        // Textové události nativního socketu WebView převezme až po probuzení.
        lastMessage.current = Date.now();
      }
      foregroundGrace.current = Date.now() + 5000;
      setClock(Date.now());
      tryNow();
    };
    const online = () => {
      if (!wanted.current) return;
      if (
        ws.current &&
        (ws.current.readyState !== WebSocket.OPEN ||
          Date.now() - lastMessage.current > 5000)
      )
        closeStale.current?.();
      tryNow();
    };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", online);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", online);
    };
  }, []);
  useEffect(() => {
    // Záměr zůstat v hovoru přežije i přechod connected → idle při reconnectu.
    // Ukončení hovoru a unmount uvolní session přes audio.close().
    audio.setCallActive(wanted.current);
  }, [status, retryAttempt]);
  useEffect(() => {
    if (!("mediaSession" in navigator) || !connected) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: `Mluvka — ${currentChannel?.name || "kanál"}`,
      artist: "Mluvka",
      artwork: [{ src: "/icons/512.png", sizes: "512x512", type: "image/png" }],
    });
  }, [connected, currentChannel?.name]);
  useEffect(() => {
    if (!("mediaSession" in navigator) || !connected) return;
    navigator.mediaSession.playbackState = "playing";
    navigator.mediaSession.setActionHandler("play", () =>
      change("microphone", false),
    );
    navigator.mediaSession.setActionHandler("pause", () =>
      change("microphone", true),
    );
    return () => {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = "none";
      navigator.mediaSession.setActionHandler("play", null);
      navigator.mediaSession.setActionHandler("pause", null);
    };
  }, [connected]);
  useEffect(() => {
    if (!settings.wakeLock || !connected || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    let disposed = false;
    const acquire = async () => {
      if (document.visibilityState !== "visible" || (lock && !lock.released))
        return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (disposed) await next.release();
        else lock = next;
      } catch {
        setNotice(
          "Displej nelze udržet zapnutý. Zkontrolujte úsporný režim zařízení.",
        );
      }
    };
    void acquire();
    document.addEventListener("visibilitychange", acquire);
    return () => {
      disposed = true;
      void lock?.release();
      document.removeEventListener("visibilitychange", acquire);
    };
  }, [connected, settings.wakeLock]);
  function change<K extends keyof Settings>(key: K, value: Settings[K]) {
    setSettings((s) => ({ ...s, [key]: value }));
  }
  function peerChange(client: Client, patch: Partial<Peer>) {
    if (!client.uid) return;
    const pref = {
      ...(peers[client.uid] || { volume: 1, muted: false }),
      ...patch,
    };
    setPeers((old) => ({ ...old, [client.uid!]: pref }));
    // Posuvník může generovat desítky událostí/s; síťové změny slučujeme.
    clearTimeout(peerTimer.current);
    const transmit = () => {
      peerSentAt.current = Date.now();
      send({ type: "peer", uid: client.uid, ...pref });
    };
    const elapsed = Date.now() - peerSentAt.current;
    if (patch.muted !== undefined || elapsed >= 100) transmit();
    else peerTimer.current = setTimeout(transmit, 100 - elapsed);
  }
  function join(channel: Channel) {
    if (channel.id === me?.channel) return;
    if (channel.password) {
      setMove(channel);
      setMovePassword("");
    } else moveTo(channel.id, "");
  }
  function moveTo(channel: number, password: string) {
    pendingMove.current = { channel, password };
    send({ type: "move", channel, password });
  }
  function stopLongPress() {
    clearTimeout(longPress.current);
  }
  function transmit(text: string) {
    const privateId = thread.startsWith("private:")
      ? Number(thread.split(":")[1])
      : undefined;
    send({
      type: "chat",
      target: privateId ? "private" : thread,
      client: privateId,
      text,
    });
    pendingEchoes.current.push({
      thread: currentThread,
      text,
      time: Date.now(),
    });
  }
  const sameMessage = (a: ThreadMessage, b: ThreadMessage) =>
    a.time === b.time && a.from === b.from && a.thread === b.thread;
  function startEdit(target?: ThreadMessage) {
    if (
      !target ||
      target.from !== me?.id ||
      target.thread !== currentThread ||
      !editable(target.text, isFileUrl)
    )
      return;
    setEditing(target);
    setText(target.text);
  }
  function editLast() {
    const last = [...visibleMessages]
      .reverse()
      .find((m) => m.from === me?.id && editable(m.text, isFileUrl));
    startEdit(last);
  }
  function cancelEdit() {
    setEditing(undefined);
    setText("");
  }
  function sendChat(text: string) {
    if (!text.trim() || !me) return;
    if (editing) {
      const current = messagesRef.current.find((m) => sameMessage(m, editing));
      setEditing(undefined);
      setText("");
      if (!current || text === current.text) return;
      transmit(formatCorrection(current.text, text));
      updateMessages((old) =>
        old.map((m) =>
          sameMessage(m, editing) ? { ...m, text, edited: true } : m,
        ),
      );
      return;
    }
    transmit(text);
    updateMessages((old) => [
      ...old.slice(-499),
      {
        target: thread,
        thread: currentThread,
        from: me.id,
        uid: me.uid || undefined,
        name: me.name,
        text,
        time: Date.now(),
      },
    ]);
    setText("");
  }
  async function toggleTest() {
    if (isNative) return;
    try {
      if (!audio.context) await audio.start();
      audio.test(!testing);
      setTesting(!testing);
      await refreshDevices();
    } catch {
      setError("Test mikrofonu nelze spustit. Povolte mikrofon v prohlížeči.");
    }
  }
  function sortedChannels(parent: number): Channel[] {
    const siblings = room?.channels.filter((c) => c.parent === parent) || [];
    const result: Channel[] = [];
    let previous = 0;
    while (result.length < siblings.length) {
      const next =
        siblings.find((c) => c.order === previous && !result.includes(c)) ||
        siblings.find((c) => !result.includes(c));
      if (!next) break;
      result.push(next);
      previous = next.id;
    }
    return result;
  }
  function renderChannels(
    parent = 0,
    depth = 0,
    seen = new Set<number>(),
  ): React.ReactNode {
    if (depth > 30) return null;
    return sortedChannels(parent).map((c) => {
      if (seen.has(c.id)) return null;
      const nextSeen = new Set(seen).add(c.id);
      const members =
        room?.clients
          .filter((p) => p.channel === c.id)
          .sort((a, b) => a.name.localeCompare(b.name, "cs")) || [];
      const children = room?.channels.some((ch) => ch.parent === c.id);
      return (
        <div key={c.id} className="channel-group">
          <div
            className={`channel-row ${c.id === me?.channel ? "current" : ""}`}
            style={{ paddingLeft: 14 + depth * 15 }}
          >
            <button
              className="collapse"
              aria-label={`${collapsed.has(c.id) ? "Rozbalit" : "Sbalit"} ${c.name}`}
              onClick={() =>
                setCollapsed((old) => {
                  const next = new Set(old);
                  if (next.has(c.id)) next.delete(c.id);
                  else next.add(c.id);
                  return next;
                })
              }
            >
              <span className={collapsed.has(c.id) ? "" : "expanded"}>
                <Icon name="chevron" size={12} />
              </span>
            </button>
            <button
              className="channel-button"
              data-channel={c.id}
              title="Dvojklikem vstoupíte do kanálu"
              onDoubleClick={() => join(c)}
              onKeyDown={(e) => {
                if (e.key === "Enter") join(c);
              }}
            >
              <Icon name="channel" size={18} />
              <span>{c.name}</span>
              {c.password && <Icon name="lock" size={13} />}
              <small>{members.length}</small>
            </button>
            <button
              className="join-channel"
              aria-label={`Vstoupit do ${c.name}`}
              onClick={() => join(c)}
            >
              <Icon name="chevron" size={14} />
            </button>
          </div>
          {!collapsed.has(c.id) && (
            <>
              <div className="members" style={{ paddingLeft: 33 + depth * 15 }}>
                {members.map((p) => (
                  <button
                    key={p.id}
                    data-client={p.id}
                    className={`client-row ${(p.id === me?.id ? selfTalking : talking.has(p.id)) ? "talking" : ""}`}
                    onPointerDown={(e) => {
                      if (e.pointerType === "mouse") return;
                      touchStart.current = { x: e.clientX, y: e.clientY };
                      stopLongPress();
                      longPress.current = setTimeout(
                        () => setPeerClient(p),
                        500,
                      );
                    }}
                    onPointerMove={(e) => {
                      const start = touchStart.current;
                      if (
                        start &&
                        Math.hypot(e.clientX - start.x, e.clientY - start.y) >
                          10
                      )
                        stopLongPress();
                    }}
                    onPointerUp={stopLongPress}
                    onPointerCancel={stopLongPress}
                    onLostPointerCapture={stopLongPress}
                    onClick={() => setPeerClient(p)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setPeerClient(p);
                    }}
                  >
                    <Avatar
                      client={p}
                      talking={
                        p.id === me?.id ? selfTalking : talking.has(p.id)
                      }
                    />
                    <span className="client-name">
                      {p.name}
                      {p.id === room?.self && <small> vy</small>}
                    </span>
                    <span className="client-icons">
                      {sharing.state.clients.some(c => c.client === p.id && c.uid === p.uid && c.sharing) && <span className="share-tree-icon" title="Sdílí obrazovku" onClick={(event) => {
                        const share = sharing.state.shares.find(s => s.client === p.id && s.uid === p.uid && s.session !== sharing.state.self);
                        if (share) {
                          event.stopPropagation();
                          sharing.controller.watch(share);
                          setMobile("chat");
                        }
                      }}><ScreenIcon /></span>}
                      {sharing.state.clients.some(c => c.client === p.id && c.uid === p.uid) && <span title="Připojen přes Mluvku"><MluvkaIcon /></span>}
                      {p.microphone && <Icon name="micOff" size={14} />}{" "}
                      {p.deafen && <Icon name="deaf" size={14} />}{" "}
                      {p.away && <Icon name="moon" size={14} />}{" "}
                      {p.uid && peers[p.uid]?.muted && (
                        <span className="local-muted" title="Lokálně ztlumen">
                          M
                        </span>
                      )}
                      <span className="talk-dot" title="Mluví" />
                    </span>
                  </button>
                ))}
              </div>
              {children && renderChannels(c.id, depth + 1, nextSeen)}
            </>
          )}
        </div>
      );
    });
  }

  return (
    <div className={`app ${connected ? "in-room" : ""}`}>
      <header className="topbar">
        <a className="brand" href="/" onClick={(e) => e.preventDefault()}>
          <span className="brand-mark">
            <Icon name="wave" size={25} />
          </span>
          mluvka<span className="brand-dot">.</span>
        </a>
        <div className={`connection-status ${connected ? "online" : ""}`}>
          <i />
          {connected
            ? "Připojeno"
            : status === "connecting"
              ? "Připojuji…"
              : "Připraveno k hovoru"}
        </div>
      </header>
      {retryAttempt > 0 && (
        <div className="reconnect-banner" role="status">
          <span>
            {restriction?.kind === "cooldown" && remaining > 0
              ? `Vlastní ochranná pauza připojování skončí za ${countdown}`
              : restarting.current
                ? "Mluvka se aktualizuje — připojuji znovu…"
                : `Spojení ztraceno — připojuji znovu (pokus ${retryAttempt})…`}
          </span>
          <button
            className="secondary"
            disabled={restriction?.kind === "cooldown" && remaining > 0}
            onClick={() => {
              retryAfter.current = 0;
              tryNow();
            }}
          >
            Zkusit hned
          </button>
          <button className="secondary" onClick={disconnect}>
            Zrušit
          </button>
        </div>
      )}
      {(error || notice) && (
        <div
          className={`toast ${error ? "error" : ""}`}
          role={error ? "alert" : "status"}
        >
          <Icon name="info" />
          {!error && noticeUser && (
            <Avatar
              client={noticeUser}
              onClick={() => setPeerClient(noticeUser)}
            />
          )}
          <span>{error || notice}</span>
          <button
            aria-label="Zavřít upozornění"
            onClick={() => {
              setError("");
              setNotice("");
            }}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
      {!connected ? (
        <main className="login-layout">
          <Vlna />
          <section className="login-card" aria-label="Připojení k serveru">
            {status === "connecting" && (
              <div className="connecting-card" role="status">
                <p>
                  Připojuji k {lastLogin.current.server} jako{" "}
                  {lastLogin.current.nickname}…
                </p>
                <button className="secondary" onClick={disconnect}>
                  Zrušit
                </button>
              </div>
            )}
            {invitation && (
              <div className="invitation-heading">
                <div className="eyebrow">MÁŠ MÍSTO U NÁS</div>
                <h1>Pozvánka na {invitation.name || invitation.server}</h1>
                {invitation.channel && <p>Kanál: {invitation.channel}</p>}
              </div>
            )}
            <form
              className={invitation ? "invitation-form" : undefined}
              ref={form}
              hidden={autoStarting && status === "connecting"}
              onSubmit={connect}
              aria-busy={status === "connecting"}
            >
              <label>
                Přezdívka
                <input
                  name="nickname"
                  autoComplete="nickname"
                  required
                  maxLength={30}
                  placeholder="Přezdívka"
                  value={login.nickname}
                  onChange={(e) =>
                    setLogin({ ...login, nickname: e.target.value })
                  }
                />
              </label>
              <InvitationDetails active={!!invitation}>
                <label>
                  Adresa serveru
                  <input
                    name="server"
                    required
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="ts.example.cz:9987"
                    value={login.server}
                    onChange={(e) =>
                      setLogin({ ...login, server: e.target.value })
                    }
                  />
                </label>
                <label>
                  Heslo serveru <span className="optional">volitelné</span>
                  <input
                    name="password"
                    type="password"
                    autoComplete="off"
                    value={login.password}
                    onChange={(e) =>
                      setLogin({ ...login, password: e.target.value })
                    }
                    placeholder="Pokud server heslo vyžaduje"
                  />
                </label>
                <details>
                  <summary>
                    Výchozí kanál <span>volitelné</span>
                  </summary>
                  <div className="advanced-fields">
                    <label>
                      Název nebo cesta kanálu
                      <input
                        value={login.channel}
                        onChange={(e) =>
                          setLogin({ ...login, channel: e.target.value })
                        }
                        placeholder="Parta / Večer"
                      />
                    </label>
                    <label>
                      Heslo kanálu
                      <input
                        name="channel_password"
                        type="password"
                        autoComplete="off"
                        value={login.channel_password}
                        onChange={(e) =>
                          setLogin({
                            ...login,
                            channel_password: e.target.value,
                          })
                        }
                      />
                    </label>
                  </div>
                </details>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={login.remember}
                    onChange={(e) =>
                      setLogin({
                        ...login,
                        remember: e.target.checked,
                        auto: e.target.checked && login.auto,
                        passwords: e.target.checked && login.passwords,
                      })
                    }
                  />
                  Zapamatovat připojení
                </label>
                {login.remember && (
                  <label className="check subtle">
                    <input
                      type="checkbox"
                      checked={login.passwords}
                      onChange={(e) =>
                        setLogin({ ...login, passwords: e.target.checked })
                      }
                    />
                    Zapamatovat i hesla na tomto zařízení
                  </label>
                )}
                {login.remember && (
                  <label className="check subtle">
                    <input
                      type="checkbox"
                      checked={login.auto}
                      onChange={(e) =>
                        setLogin({ ...login, auto: e.target.checked })
                      }
                    />
                    Připojit automaticky po spuštění
                  </label>
                )}
              </InvitationDetails>
              <button
                className="primary connect-button"
                disabled={status === "connecting" || banActive}
                type="submit"
              >
                {status === "connecting"
                  ? "Navazuji spojení…"
                  : invitation
                    ? "Připojit"
                    : load<Login | null>("login", null)?.server
                      ? "Připojit se znovu"
                      : "Připojit se"}
                <Icon name="chevron" size={19} />
              </button>
              {status === "connecting" && (
                <div
                  className="voice-controls"
                  role="group"
                  aria-label="Zvuk při připojování"
                >
                  <button
                    type="button"
                    className="control-button"
                    aria-label="Ztlumit mikrofon"
                    aria-pressed={settings.microphone}
                    onClick={() => change("microphone", !settings.microphone)}
                  >
                    <Icon name={settings.microphone ? "micOff" : "mic"} />
                    <span>Mikrofon</span>
                  </button>
                  <button
                    type="button"
                    className="control-button"
                    aria-label="Ztlumit zvuk"
                    aria-pressed={settings.deafen}
                    onClick={() => change("deafen", !settings.deafen)}
                  >
                    <Icon name={settings.deafen ? "deaf" : "headphones"} />
                    <span>Zvuk</span>
                  </button>
                </div>
              )}
            </form>
            {invitation &&
              (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
                (navigator.platform === "MacIntel" &&
                  navigator.maxTouchPoints > 1)) &&
              !matchMedia("(display-mode: standalone)").matches &&
              !(navigator as Navigator & { standalone?: boolean })
                .standalone && (
                <p className="help">
                  Chceš Mluvku jako aplikaci? Nejdřív se připoj, pak Sdílet →
                  Přidat na plochu. V aplikaci zvol „Vložit pozvánku“ a vlož
                  stejný odkaz.
                </p>
              )}
            <Install />
            {!invitation && (
              <div className="login-tools">
                <button onClick={() => setShowPasteInvite(true)}>
                  Vložit pozvánku
                </button>
                <button onClick={() => setShowSettings(true)}>
                  <Icon name="settings" size={15} />
                  Nastavení zvuku
                </button>
                <button
                  onClick={() => {
                    setIdentityText(load("identity", ""));
                    setShowIdentity(true);
                  }}
                >
                  <Icon name="user" size={15} />
                  Identita
                </button>
              </div>
            )}
          </section>
        </main>
      ) : (
        <>
          <nav className="mobile-tabs" aria-label="Hlavní zobrazení">
            <button
              className={mobile === "channels" ? "active" : ""}
              onClick={() => setMobile("channels")}
            >
              <Icon name="channel" />
              Kanály
            </button>
            <button
              className={mobile === "chat" ? "active" : ""}
              onClick={() => setMobile("chat")}
            >
              <Icon name="chat" />
              Chat{" "}
              <UnreadBadge
                count={mobile === "channels" ? notifications.total : 0}
              />
            </button>
          </nav>
          <main className={`workspace mobile-${mobile}`}>
            <aside className="channel-panel">
              <div className="server-heading">
                <span className="server-symbol">
                  <Icon name="server" size={22} />
                </span>
                <div>
                  <h2>{room?.name}</h2>
                  <p>
                    <i />
                    {room?.clients.length} online
                  </p>
                </div>
              </div>
              <div className="invite-actions">
                <button
                  className="secondary"
                  onClick={() => setShowInvite(true)}
                >
                  Pozvat
                </button>
                <button
                  className="text-button"
                  onClick={() => setShowPasteInvite(true)}
                >
                  Vložit pozvánku
                </button>
              </div>
              <div className="panel-label">
                KANÁLY<span>{room?.channels.length}</span>
              </div>
              <div className="channel-tree">{renderChannels()}</div>
              <div className="channel-hint">
                <Icon name="info" size={15} />
                <span>
                  Dvojklikem přejdete do kanálu.
                  <br />
                  Kliknutím na člověka upravíte hlasitost.
                </span>
              </div>
            </aside>
            <section className="chat-panel">
              <header className="room-heading">
                <div className="room-title">
                  <span className="room-hash">
                    <Icon name="channel" size={28} />
                  </span>
                  <div>
                    <h1>{currentChannel?.name || "Připojuji kanály…"}</h1>
                    <p>
                      {currentChannel?.topic ||
                        "Tady jste na správné frekvenci."}
                    </p>
                  </div>
                </div>
                <span className="member-count">
                  <Icon name="user" size={16} />
                  {
                    room?.clients.filter((c) => c.channel === me?.channel)
                      .length
                  }
                </span>
              </header>
              <SharingArea controller={sharing.controller} output={settings.output} />
              <nav className="chat-tabs" aria-label="Chat">
                <button
                  className={thread === "channel" ? "active" : ""}
                  onClick={() => setThread("channel")}
                >
                  <Icon name="chat" size={16} />
                  Kanál{" "}
                  <UnreadBadge
                    count={
                      notifications.unread[
                        currentThread.startsWith("channel:")
                          ? currentThread
                          : `channel:${me?.channel}`
                      ]
                    }
                  />
                </button>
                <button
                  className={thread === "server" ? "active" : ""}
                  onClick={() => setThread("server")}
                >
                  Server <UnreadBadge count={notifications.unread.server} />
                </button>
                {Object.entries(privateTabs).map(([id, name]) => (
                  <div
                    className="private-tab"
                    key={id}
                    data-active={thread === `private:${id}`}
                  >
                    <button onClick={() => setThread(`private:${id}`)}>
                      <Avatar
                        client={knownUsers.current.get(Number(id)) || { name }}
                        className="tab-avatar"
                      />
                      {name}{" "}
                      <UnreadBadge
                        count={notifications.unread[`private:${id}`]}
                      />
                    </button>
                    <button
                      aria-label={`Zavřít chat ${name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setPrivateTabs((old) => {
                          const next = { ...old };
                          delete next[Number(id)];
                          return next;
                        });
                        notifications.forget(`private:${id}`);
                        setThread("channel");
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </nav>
              <div className="messages" role="log" aria-label="Zprávy">
                <div className="chat-welcome">
                  <span className="welcome-icon">
                    <Icon
                      name={thread === "channel" ? "wave" : "chat"}
                      size={34}
                    />
                  </span>
                  <div className="eyebrow">JSTE TU. OSTATNÍ VÁS USLYŠÍ.</div>
                  <h2>
                    {thread === "channel"
                      ? `Vítejte v kanálu ${currentChannel?.name || "Mluvky"}.`
                      : thread === "server"
                        ? "Zpráva pro celý server."
                        : `Rozhovor s ${privateTabs[Number(thread.split(":")[1])] || "kamarádem"}.`}
                  </h2>
                  <p>
                    {thread === "channel"
                      ? "Zapněte mikrofon, nebo napište první zprávu."
                      : "Tady začíná váš rozhovor."}
                  </p>
                </div>
                <div className="date-divider">
                  <span>DNES</span>
                </div>
                {visibleMessages.map((m, i) => (
                  <article
                    className="message"
                    key={i}
                    data-editing={
                      editing && sameMessage(m, editing) ? "" : undefined
                    }
                  >
                    <Avatar
                      client={m}
                      className="message-avatar"
                      onClick={() => setPeerClient(messageClient(m))}
                    />
                    <div>
                      <div className="message-meta">
                        <strong>{m.name}</strong>
                        {m.from === me?.id && <small>vy</small>}
                        <time>
                          {new Date(m.time).toLocaleTimeString("cs", {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </time>
                        {m.edited && (
                          <small className="message-edited">upraveno</small>
                        )}
                        {m.from === me?.id &&
                          editable(m.text, isFileUrl) && (
                            <button
                              type="button"
                              className="message-edit"
                              aria-label="Upravit zprávu"
                              title="Upravit zprávu"
                              onClick={() => startEdit(m)}
                            >
                              <Icon name="edit" size={13} />
                            </button>
                          )}
                      </div>
                      <MessageBody
                        text={m.text}
                        context={{
                          token: uploadToken,
                          server: login.server,
                          serverUID: room?.server_uid,
                          channels: room?.channels || [],
                        }}
                        requestLink={(name) => {
                          const text = `Můžeš mi ${name} poslat přes Mluvku nebo jako odkaz? Z TeamSpeaku 5/6 ho v prohlížeči nestáhnu.`;
                          send({
                            type: "chat",
                            target: "private",
                            client: m.from,
                            text,
                          });
                          setPrivateTabs((old) => ({
                            ...old,
                            [m.from]: m.name,
                          }));
                          pendingEchoes.current.push({
                            thread: `private:${m.from}`,
                            text,
                            time: Date.now(),
                          });
                          updateMessages((old) => [
                            ...old.slice(-499),
                            {
                              target: "private",
                              thread: `private:${m.from}`,
                              from: me!.id,
                              name: me!.name,
                              text,
                              time: Date.now(),
                            },
                          ]);
                        }}
                      />
                    </div>
                  </article>
                ))}
                <div ref={chatEnd} />
              </div>
              <ImageComposer
                text={text}
                setText={setText}
                send={sendChat}
                editing={!!editing}
                editLast={editLast}
                cancelEdit={cancelEdit}
                token={uploadToken}
                active={connected}
                thread={currentThread}
              />
            </section>
          </main>
          <HudebniLista send={send} active={connected} />
          {(inputUnavailable || (outputBlocked && !audioBlocked)) && (
            <div className="audio-banners">
              {outputBlocked && !audioBlocked && (
                <div className="microphone-banner" role="status">
                  Zvuk potřebuje vaše klepnutí.
                  <button onClick={() => void audio.resume()}>
                    Zapnout poslech
                  </button>
                </div>
              )}
              {inputUnavailable && (
                <div className="microphone-banner" role="status">
                  Mikrofon není povolený — posloucháte jen
                  <button onClick={() => void audio.retryMicrophone()}>
                    Zkusit znovu
                  </button>
                </div>
              )}
            </div>
          )}
          <footer className="voice-bar">
            <div className="self-card">
              {me && (
                <Avatar
                  client={me}
                  talking={selfTalking}
                  onClick={() => setPeerClient(me)}
                />
              )}
              <div>
                <strong>{me?.name || login.nickname}</strong>
                <span className={selfTalking ? "transmitting" : ""}>
                  {testing
                    ? "Test mikrofonu · jen vy"
                    : settings.deafen
                      ? "Zvuk ztlumen"
                      : settings.microphone
                        ? "Mikrofon ztlumen"
                        : selfTalking
                          ? "Právě vysíláte"
                          : "Jste v kanálu"}
                </span>
              </div>
              <div className="mini-meter" aria-label="Úroveň mikrofonu">
                <i style={{ height: `${Math.min(100, level * 400)}%` }} />
              </div>
            </div>
            <div className="voice-controls">
              <button
                className={`control-button ${settings.microphone ? "muted-button" : ""}`}
                title="Ztlumit mikrofon"
                aria-label="Ztlumit mikrofon"
                aria-pressed={settings.microphone}
                onClick={() => change("microphone", !settings.microphone)}
              >
                <Icon name={settings.microphone ? "micOff" : "mic"} />
                <span>Mikrofon</span>
              </button>
              <button
                className={`control-button ${settings.deafen ? "muted-button" : ""}`}
                title="Ztlumit zvuk"
                aria-label="Ztlumit zvuk"
                aria-pressed={settings.deafen}
                onClick={() => change("deafen", !settings.deafen)}
              >
                <Icon name={settings.deafen ? "deaf" : "headphones"} />
                <span>Zvuk</span>
              </button>
              <span className="bar-separator" />
              <label className="mode-select">
                <small>VYSÍLÁNÍ</small>
                <select
                  aria-label="Režim vysílání"
                  value={settings.mode}
                  onChange={(e) =>
                    change("mode", e.target.value as Settings["mode"])
                  }
                >
                  {Object.entries(modeNames).map(([v, n]) => (
                    <option key={v} value={v}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="bar-actions">
              <SharingControls controller={sharing.controller} />
              <button
                className="control-button"
                aria-label="Nastavení"
                onClick={() => setShowSettings(true)}
              >
                <Icon name="settings" />
                <span>Nastavení</span>
              </button>
              <button
                className="disconnect control-button"
                aria-label="Odpojit"
                onClick={disconnect}
              >
                <Icon name="leave" />
                <span>Odpojit</span>
              </button>
            </div>
            {settings.mode === "ptt" && (
              <button
                className={`ptt-button ${selfTalking ? "held" : ""}`}
                disabled={settings.microphone || settings.deafen || testing}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  audio.ptt = true;
                  navigator.vibrate?.(10);
                }}
                onContextMenu={(e) => e.preventDefault()}
                onPointerUp={() => (audio.ptt = false)}
                onPointerCancel={() => (audio.ptt = false)}
                onLostPointerCapture={() => (audio.ptt = false)}
              >
                <Icon name="mic" />
                <span>Drž a mluv</span>
                <kbd>
                  {settings.key === "Space" ? "MEZERNÍK" : settings.key}
                </kbd>
              </button>
            )}
          </footer>
        </>
      )}

      {permissionHelp && (
        <div className="toast" role="status">
          <span>
            Pro trvalý přístup k mikrofonu: iPhone — Nastavení → Aplikace →
            Safari → Mikrofon → Povolit (starší iOS: Nastavení → Safari). Chrome
            na Androidu — Nastavení → Nastavení webu → Mikrofon → vyberte web →
            Povolit.
          </span>
          <button onClick={() => setPermissionHelp(false)}>Rozumím</button>
        </div>
      )}
      {restriction?.kind === "ban" && !connected && (
        <div className="reconnect-banner" role="status">
          {remaining > 0
            ? `Ban vyprší za ${countdown}`
            : "Ban vypršel — můžete se připojit znovu."}
        </div>
      )}
      {kicked && !connected && !banActive && (
        <button className="primary" onClick={() => connect()}>
          Připojit znovu
        </button>
      )}
      {connected && audioBlocked && (
        <div
          className="audio-unlock"
          role="dialog"
          aria-modal="true"
          aria-label="Zapnutí zvuku"
        >
          <button
            className="primary"
            onClick={() => {
              void audio.resume();
            }}
          >
            Klepni pro zapnutí zvuku
          </button>
          <p>Spojení běží. Zvuk potřebuje vaše klepnutí.</p>
          <button onClick={disconnect}>Odpojit</button>
        </div>
      )}
      {showSettings && (
        <div
          className="modal-backdrop"
          onClick={() => {
            setShowSettings(false);
            setCaptureKey(false);
          }}
        >
          <section
            className="modal settings-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Nastavení zvuku"
            onClick={(e) => e.stopPropagation()}
          >
            <header>
              <div>
                <div className="eyebrow">VAŠE FREKVENCE</div>
                <h2>Nastavení zvuku</h2>
              </div>
              <button
                aria-label="Zavřít nastavení"
                onClick={() => {
                  setShowSettings(false);
                  setCaptureKey(false);
                }}
              >
                <Icon name="close" />
              </button>
            </header>
            <div className="settings-body">
              <h3>Vysílání</h3>
              <label>
                Režim vysílání
                <select
                  value={settings.mode}
                  onChange={(e) =>
                    change("mode", e.target.value as Settings["mode"])
                  }
                >
                  {Object.entries(modeNames).map(([v, n]) => (
                    <option key={v} value={v}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              {settings.mode === "ptt" && (
                <div className="key-setting">
                  <span>Klávesa pro mluvení</span>
                  <button
                    className="secondary"
                    onClick={() => setCaptureKey(true)}
                  >
                    {captureKey
                      ? "Stiskněte klávesu… (Esc zruší)"
                      : settings.key === "Space"
                        ? "Mezerník"
                        : settings.key}
                  </button>
                </div>
              )}
              {settings.mode === "vad" && (
                <Range
                  label="Práh hlasové aktivace"
                  value={settings.threshold}
                  max={0.3}
                  step={0.001}
                  format={`${Math.round(settings.threshold * 100)} %`}
                  onChange={(v) => change("threshold", v)}
                />
              )}
              <div className="level-label">
                <span>Úroveň mikrofonu</span>
                <span>{Math.round(level * 100)} %</span>
              </div>
              <div className="level-meter">
                <i style={{ width: `${Math.min(100, level * 300)}%` }} />
                <span
                  style={{
                    left: `${Math.min(100, settings.threshold * 300)}%`,
                  }}
                />
              </div>
              <button
                className={`secondary test-button ${testing ? "active" : ""}`}
                disabled={isNative}
                onClick={toggleTest}
              >
                <Icon name="mic" size={17} />
                {testing ? "Ukončit test mikrofonu" : "Test mikrofonu"}
              </button>
              <p className="help">
                Při testu slyšíte jen sebe. Hlas se neposílá na server. Použijte
                sluchátka.
              </p>
              <h3>Hlasitost</h3>
              <Range
                label="Hlavní hlasitost"
                value={settings.volume}
                onChange={(v) => change("volume", v)}
              />
              <Range
                label="Zesílení mikrofonu"
                value={settings.gain}
                onChange={(v) => change("gain", v)}
              />
              <h3>Upozornění</h3>
              <Range
                label="Hlasitost upozornění"
                value={settings.notifyVolume}
                max={1}
                onChange={(v) => change("notifyVolume", v)}
              />
              {(
                [
                  ["notifyChannel", "Zvuk u zpráv v kanálu"],
                  ["notifyServer", "Zvuk u zpráv na serveru"],
                  ["notifyPrivate", "Zvuk u soukromých zpráv"],
                  ["notifyPoke", "Zvuk u šťouchnutí"],
                ] as const
              ).map(([key, label]) => (
                <label className="check" key={key}>
                  <input
                    type="checkbox"
                    checked={settings[key]}
                    onChange={(e) => change(key, e.target.checked)}
                  />
                  {label}
                </label>
              ))}
              <label className="check">
                <input
                  type="checkbox"
                  checked={settings.systemNotifications}
                  onChange={(e) => {
                    if (!e.target.checked) {
                      change("systemNotifications", false);
                      return;
                    }
                    if (
                      !("Notification" in window) ||
                      !("serviceWorker" in navigator)
                    ) {
                      setError(
                        "Systémová upozornění tento prohlížeč nepodporuje. Na iOS přidejte Mluvku na plochu.",
                      );
                      return;
                    }
                    void Notification.requestPermission()
                      .then((permission) => {
                        change("systemNotifications", permission === "granted");
                        if (permission !== "granted")
                          setError(
                            "Upozornění nejsou povolená. Změňte oprávnění v nastavení prohlížeče.",
                          );
                      })
                      .catch(() =>
                        setError("Upozornění se nepodařilo povolit."),
                      );
                  }}
                />
                Upozornění systému
              </label>
              <p className="help">
                Na pozadí, dokud aplikace běží. Na iOS je potřeba přidat Mluvku
                na plochu.
              </p>
              <h3>Zařízení</h3>
              <label>
                Mikrofon
                <select
                  disabled={isNative}
                  value={settings.input}
                  onChange={(e) => change("input", e.target.value)}
                >
                  <option value="">Výchozí zařízení</option>
                  {devices
                    .filter(
                      (d) =>
                        d.kind === "audioinput" &&
                        d.deviceId &&
                        d.deviceId !== "default",
                    )
                    .map((d, i) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || `Mikrofon ${i + 1}`}
                      </option>
                    ))}
                </select>
              </label>
              {"setSinkId" in AudioContext.prototype ? (
                <label>
                  Zvukový výstup
                  <select
                    disabled={isNative}
                    value={settings.output}
                    onChange={(e) => change("output", e.target.value)}
                  >
                    <option value="">Výchozí zařízení</option>
                    {devices
                      .filter(
                        (d) =>
                          d.kind === "audiooutput" &&
                          d.deviceId &&
                          d.deviceId !== "default",
                      )
                      .map((d, i) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label || `Výstup ${i + 1}`}
                        </option>
                      ))}
                  </select>
                </label>
              ) : (
                <p className="help">
                  Tento prohlížeč neumí měnit zvukový výstup. Změňte ho v
                  nastavení systému.
                </p>
              )}
              <h3>Kvalita zvuku</h3>
              <label>
                Kvalita zvuku
                <select
                  value={settings.quality}
                  onChange={(e) =>
                    change("quality", e.target.value as Settings["quality"])
                  }
                >
                  <option value="high">Vysoká (64 / 96 kb/s)</option>
                  <option value="economy">Úsporná (32 / 48 kb/s)</option>
                </select>
              </label>
              <p className="help">
                Kvalita poslechu se použije při dalším připojení. Kompresor
                vyrovnává hlasitost mikrofonu; hlasová aktivace má předběh 100
                ms. Práh se měří před kompresorem.
              </p>
              <h3>Zpracování mikrofonu</h3>
              {(
                [
                  ["echo", "Potlačení ozvěny"],
                  ["noise", "Potlačení šumu"],
                  [
                    "autoGain",
                    "Automatické zesílení prohlížeče (může zesilovat začátky)",
                  ],
                  ["beep", "Pípnutí při příchodu a odchodu"],
                  ["wakeLock", "Nezhasínat displej"],
                ] as const
              ).map(([key, label]) => (
                <label className="check" key={key}>
                  <input
                    type="checkbox"
                    checked={settings[key]}
                    onChange={(e) => change(key, e.target.checked)}
                  />
                  {label}
                </label>
              ))}
              <AudioDebug />
              <button
                className="text-button"
                onClick={() => {
                  setShowSettings(false);
                  setIdentityText(load("identity", ""));
                  setShowIdentity(true);
                }}
              >
                Exportovat / Importovat identitu
              </button>
            </div>
            <footer>
              <span>Ukládá se automaticky do prohlížeče.</span>
              <button
                className="primary"
                onClick={() => {
                  setShowSettings(false);
                  setCaptureKey(false);
                }}
              >
                Hotovo
              </button>
            </footer>
          </section>
        </div>
      )}
      {showInvite && connected && (
        <InviteDialog
          login={lastLogin.current}
          name={room?.name || login.server}
          close={() => setShowInvite(false)}
        />
      )}
      {showPasteInvite && (
        <PasteInvitation
          accept={acceptInvitation}
          close={() => setShowPasteInvite(false)}
        />
      )}
      {showIdentity && (
        <div className="modal-backdrop">
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label="TS identita"
          >
            <header>
              <h2>Vaše TS identita</h2>
              <button
                aria-label="Zavřít identitu"
                onClick={() => setShowIdentity(false)}
              >
                <Icon name="close" />
              </button>
            </header>
            <p className="help">
              Identita uchovává vaše oprávnění na serveru. Text si můžete
              zálohovat nebo sem vložit identitu z jiné Mluvky. Nikomu ji
              neposílejte.
            </p>
            <label>
              Exportovat / Importovat identitu
              <textarea
                rows={5}
                value={identityText}
                onChange={(e) => setIdentityText(e.target.value)}
                placeholder="Identita se vytvoří při prvním připojení."
                spellCheck={false}
              />
            </label>
            <footer>
              <button
                className="secondary"
                disabled={!identityText}
                onClick={() =>
                  navigator.clipboard
                    .writeText(identityText)
                    .then(() => setNotice("Identita byla zkopírována."))
                    .catch(() => setError("Text označte a zkopírujte ručně."))
                }
              >
                Kopírovat export
              </button>
              <button
                className="primary"
                disabled={connected || !identityText.trim()}
                onClick={() => {
                  if (!/^\d+V[A-Za-z0-9+/=]+$/.test(identityText.trim())) {
                    setError(
                      "Vložte úplný text identity exportovaný z Mluvky.",
                    );
                    return;
                  }
                  save("identity", identityText.trim());
                  setShowIdentity(false);
                  setNotice("Identita se použije při příštím připojení.");
                }}
              >
                Importovat identitu
              </button>
            </footer>
            {connected && (
              <p className="help">Pro import se nejprve odpojte.</p>
            )}
          </section>
        </div>
      )}
      {move && (
        <div className="modal-backdrop">
          <form
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label="Heslo kanálu"
            onSubmit={(e) => {
              e.preventDefault();
              moveTo(move.id, movePassword);
              setMove(undefined);
            }}
          >
            <header>
              <h2>
                <Icon name="lock" /> {move.name}
              </h2>
              <button
                type="button"
                aria-label="Zrušit přesun"
                onClick={() => setMove(undefined)}
              >
                <Icon name="close" />
              </button>
            </header>
            <label>
              Heslo kanálu
              <input
                autoFocus
                type="password"
                autoComplete="off"
                value={movePassword}
                onChange={(e) => setMovePassword(e.target.value)}
              />
            </label>
            <button type="submit" className="primary">
              Vstoupit do kanálu
            </button>
          </form>
        </div>
      )}
      {peerClient && (
        <div
          className="modal-backdrop"
          onClick={() => setPeerClient(undefined)}
        >
          <section
            className="modal peer-modal"
            onPointerDown={(e) => {
              sheetStart.current = e.clientY;
            }}
            onPointerUp={(e) => {
              if (
                sheetStart.current !== undefined &&
                e.clientY - sheetStart.current > 90 &&
                !(e.target as HTMLElement).closest("input,button")
              )
                setPeerClient(undefined);
              sheetStart.current = undefined;
            }}
            role="dialog"
            aria-modal="true"
            aria-label={`Uživatel ${peerClient.name}`}
            onClick={(e) => e.stopPropagation()}
          >
            <header>
              <div className="peer-heading">
                <Avatar client={peerClient} />
                <h2>{peerClient.name}</h2>
              </div>
              <button
                aria-label="Zavřít uživatele"
                onClick={() => setPeerClient(undefined)}
              >
                <Icon name="close" />
              </button>
            </header>
            <button
              className="secondary"
              onClick={() => setShowColors((open) => !open)}
            >
              Barva…
            </button>
            {showColors && (
              <div className="user-colors" aria-label="Barva uživatele">
                <p className="help">Barvu vidíte jen vy. Ostatním se nemění.</p>
                <div className="color-palette">
                  {userPalette.map((color, index) => (
                    <button
                      key={color}
                      aria-label={`Barva ${index + 1}`}
                      style={{ background: color, color: "#152016" }}
                      aria-pressed={colors[colorKey(peerClient)] === color}
                      onClick={() =>
                        setColors((old) => ({
                          ...old,
                          [colorKey(peerClient)]: color,
                        }))
                      }
                    >
                      {colors[colorKey(peerClient)] === color ? "✓" : "Aa"}
                    </button>
                  ))}
                </div>
                <button
                  className="secondary"
                  onClick={() =>
                    setColors((old) => {
                      const next = { ...old };
                      delete next[colorKey(peerClient)];
                      return next;
                    })
                  }
                >
                  Automaticky
                </button>
              </div>
            )}
            {peerClient.id !== me?.id ? (
              <>
                {sharing.state.shares.some(s => s.client === peerClient.id && s.uid === peerClient.uid && s.session !== sharing.state.self) && (
                  <button className="primary" onClick={() => {
                    const share = sharing.state.shares.find(s => s.client === peerClient.id && s.uid === peerClient.uid && s.session !== sharing.state.self);
                    if (share) sharing.controller.watch(share);
                    setMobile("chat");
                    setPeerClient(undefined);
                  }}><ScreenIcon />Sledovat obrazovku</button>
                )}
                <Range
                  label="Hlasitost uživatele"
                  value={
                    peerClient.uid ? (peers[peerClient.uid]?.volume ?? 1) : 1
                  }
                  onChange={(v) => peerChange(peerClient, { volume: v })}
                />
                <label className="check">
                  <input
                    type="checkbox"
                    disabled={!peerClient.uid}
                    checked={
                      peerClient.uid
                        ? (peers[peerClient.uid]?.muted ?? false)
                        : false
                    }
                    onChange={(e) =>
                      peerChange(peerClient, { muted: e.target.checked })
                    }
                  />
                  Lokálně ztlumit
                </label>
                <p className="help">
                  Měníte jen svůj poslech. Nastavení se pamatuje podle identity
                  uživatele.
                </p>
                <button
                  className="primary"
                  onClick={() => {
                    setPrivateTabs((old) => ({
                      ...old,
                      [peerClient.id]: peerClient.name,
                    }));
                    setThread(`private:${peerClient.id}`);
                    setMobile("chat");
                    setPeerClient(undefined);
                  }}
                >
                  <Icon name="chat" size={17} />
                  Napsat zprávu
                </button>
              </>
            ) : (
              <p className="help">
                To jste vy. Mikrofon a zvuk upravíte ve spodní liště.
              </p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function AudioDebug() {
  const [stats, setStats] = useState(audioDiagnostics);
  const [copied, setCopied] = useState("");
  useEffect(() => {
    const timer = setInterval(() => setStats(audioDiagnostics()), 1000);
    return () => clearInterval(timer);
  }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(audioDiagnostics(), null, 2));
      setCopied("Diagnostika zkopírována");
    } catch { setCopied("Kopírování se nezdařilo. Povolte přístup ke schránce."); }
  };
  return (
    <details className="audio-diagnostics">
      <summary>Diagnostika zvuku</summary>
      <p>Technické údaje za posledních 30 s, bez údajů o serveru a účastnících.</p>
      <dl>
        <dt>Buffer / cíl</dt><dd>{stats.bufferMs} / {stats.targetBufferMs} ms</dd>
        <dt>Podtečení za minutu / celkem</dt><dd>{stats.underrunsLastMinute} / {stats.underruns}</dd>
        <dt>PLC / ztracené / zahozené</dt><dd>{stats.plcFrames} / {stats.lostFrames} / {stats.droppedFrames}</dd>
        <dt>Zahozené vstupní rámce</dt><dd>{stats.droppedCaptureFrames}</dd>
        <dt>Mezera p95 / max</dt><dd>{stats.incomingGapP95Ms} / {stats.incomingGapMaxMs} ms</dd>
        <dt>Dekódování průměr / max</dt><dd>{stats.decodeAverageMs} / {stats.decodeMaxMs} ms</dd>
        <dt>Vzorkovací frekvence / quantum</dt><dd>{stats.sampleRate ?? "—"} Hz / {stats.renderQuantum ?? "—"} vzorků</dd>
        <dt>Latence základní / výstupní</dt><dd>{stats.baseLatency === null ? "—" : (stats.baseLatency * 1000).toFixed(1)} / {stats.outputLatency === null ? "—" : (stats.outputLatency * 1000).toFixed(1)} ms</dd>
        <dt>Tok nahoru / dolů</dt><dd>{stats.upKbps} / {stats.downKbps} kb/s</dd>
        <dt>Korekce hodin</dt><dd>{stats.driftPercent} %</dd>
        <dt>Maximální skok vzorků</dt><dd>{stats.maxJump}</dd>
        <dt>Kodek / výstup</dt><dd>{stats.codec} / {stats.outputRoute}</dd>
        <dt>Síť / stav zvuku</dt><dd>{stats.effectiveType ?? "nezjištěno"} / {stats.contextState}</dd>
        <dt>Verze workletu</dt><dd>{stats.workletVersion ?? "—"}</dd>
        <dt>Build</dt><dd>{stats.build}</dd>
        <dt>Prohlížeč</dt><dd>{stats.userAgent}</dd>
      </dl>
      <button type="button" onClick={() => void copy()}>Zkopírovat diagnostiku</button>
      <p role="status">{copied}</p>
    </details>
  );
}
