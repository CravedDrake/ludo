// Voice chat: audio goes directly between browsers (WebRTC).
// Firebase only passes the connection messages.
import { db } from "./firebase.js";
import { ref, push, set, remove, onChildAdded, onChildRemoved, onDisconnect }
  from "https://www.gstatic.com/firebasejs/12.15.0/firebase-database.js";

// Later, in the game: use `rooms/${roomCode}/voice`
const ROOT = "voiceTest";
const ICE = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] }; // add a TURN server here if needed

const $ = (id) => document.getElementById(id);
const status = (text) => ($("status").textContent = text);

let session = null;

async function join() {
  $("join").disabled = true;
  status("Asking for your microphone…");
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (err) {
    status(`Could not open the microphone (${err.name}). Allow mic access and use https or localhost.`);
    $("join").disabled = false;
    return;
  }

  const peersRef = ref(db, `${ROOT}/peers`);
  const me = push(peersRef).key;
  const myPeer = ref(db, `${ROOT}/peers/${me}`);
  const inbox = ref(db, `${ROOT}/signals/${me}`);
  const peers = new Map();
  const gone = new Set();
  const s = (session = { stream, myPeer, inbox, peers, stops: [] });

  const fail = (err) => {
    console.error(err);
    status(`Error: ${err.message}`);
  };
  const send = (to, data) =>
    set(push(ref(db, `${ROOT}/signals/${to}`)), { from: me, ...data }).catch(fail);

  function peer(id) {
    if (peers.has(id)) return peers.get(id);

    const pc = new RTCPeerConnection(ICE);
    const audio = new Audio();
    audio.autoplay = true;
    const li = document.createElement("li");
    const state = document.createElement("span");
    li.append(`Player ${id.slice(-4)}`, state);
    state.textContent = "connecting";
    $("people").append(li);

    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.onicecandidate = (e) => e.candidate && send(id, { candidate: e.candidate.toJSON() });
    pc.ontrack = (e) => {
      audio.srcObject = e.streams[0];
      audio.play().catch(() => {
        status("Tap anywhere to hear the others.");
        document.addEventListener("click", () => audio.play(), { once: true });
      });
    };
    pc.onconnectionstatechange = () => (state.textContent = pc.connectionState);

    const p = { pc, audio, li, pending: [] };
    peers.set(id, p);
    return p;
  }

  function drop(id) {
    const p = peers.get(id);
    if (!p) return;
    p.pc.close();
    p.audio.srcObject = null;
    p.li.remove();
    peers.delete(id);
  }

  async function handle({ from, sdp, candidate }) {
    if (s !== session || gone.has(from)) return;
    const p = peer(from);
    if (sdp) {
      await p.pc.setRemoteDescription(sdp);
      for (const c of p.pending.splice(0)) await p.pc.addIceCandidate(c);
      if (sdp.type === "offer") {
        await p.pc.setLocalDescription(await p.pc.createAnswer());
        send(from, { sdp: p.pc.localDescription.toJSON() });
      }
    } else if (p.pc.remoteDescription) {
      await p.pc.addIceCandidate(candidate);
    } else {
      p.pending.push(candidate);
    }
  }

  try {
    await onDisconnect(myPeer).remove();
    await onDisconnect(inbox).remove();

    // handle messages one at a time, in order
    let queue = Promise.resolve();
    s.stops.push(onChildAdded(inbox, (snap) => {
      const msg = snap.val();
      remove(snap.ref);
      queue = queue.then(() => handle(msg)).catch(fail);
    }, fail));

    await set(myPeer, true);

    s.stops.push(onChildAdded(peersRef, async (snap) => {
      const id = snap.key;
      // the newer player calls the older one, so only one side sends an offer
      if (id >= me) return;
      try {
        const { pc } = peer(id);
        await pc.setLocalDescription(await pc.createOffer());
        send(id, { sdp: pc.localDescription.toJSON() });
      } catch (err) {
        fail(err);
      }
    }, fail));

    s.stops.push(onChildRemoved(peersRef, (snap) => {
      gone.add(snap.key);
      drop(snap.key);
    }));
    s.drop = drop;

    $("join").hidden = true;
    $("mute").hidden = $("leave").hidden = false;
    status("You're in voice. Others appear below when they join.");
  } catch (err) {
    await leave();
    fail(err);
  }
}

async function leave() {
  const s = session;
  if (!s) return;
  session = null;
  s.stops.forEach((stop) => stop());
  [...s.peers.keys()].forEach((id) => s.drop?.(id));
  s.stream.getTracks().forEach((t) => t.stop());
  $("join").hidden = $("join").disabled = false;
  $("mute").hidden = $("leave").hidden = true;
  $("mute").textContent = "Mute mic";
  status("You left voice chat.");
  await Promise.all([remove(s.myPeer), remove(s.inbox)]).catch(console.error);
}

$("join").onclick = join;
$("leave").onclick = leave;
$("mute").onclick = () => {
  const track = session.stream.getAudioTracks()[0];
  track.enabled = !track.enabled;
  $("mute").textContent = track.enabled ? "Mute mic" : "Unmute mic";
};
