// Data layer. With Supabase settings (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) it stores
// everything in your Supabase project; without them it runs in preview mode and keeps data in
// this browser only. It exposes the small document API the app uses:
//   db.collection("bills").doc()          -> new ref     db.doc("bills/<id>") -> ref
//   ref.set(data) / ref.update(patch) / ref.delete()
//   db.collection("bills").onSnapshot(cb, onError)
import { createClient } from "@supabase/supabase-js";

const URL_ = import.meta.env.VITE_SUPABASE_URL;
const KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
export const supabase = URL_ && KEY ? createClient(URL_, KEY) : null;
export const mode = supabase ? "supabase" : "local";

const TABLE = "tracker_docs";
const BUCKET = "tracker-photos";
const COLLS = ["holdings", "bills"];

export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

// ---------- in-memory cache + listeners ----------
const cache = { holdings: new Map(), bills: new Map() };
const listeners = { holdings: new Set(), bills: new Set() };
function emit(coll) {
  const docs = [...cache[coll].entries()].map(([id, data]) => ({ id, data: () => data }));
  for (const l of listeners[coll]) l.cb({ docs, metadata: { fromCache: false } });
}
function emitError(e) { for (const c of COLLS) for (const l of listeners[c]) l.err && l.err(e); }

// ---------- auth ----------
let userId = null;
export async function currentUser() {
  if (!supabase) return { id: "local", email: "preview" };
  const { data } = await supabase.auth.getSession();
  userId = data.session?.user?.id || null;
  return data.session?.user || null;
}
export async function signIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  userId = data.user.id;
  return data.user;
}
export async function signOut() { if (supabase) await supabase.auth.signOut(); location.reload(); }
export async function sendReset(email) {
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  if (error) throw error;
}
export async function setPassword(password) {
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
}
export function onPasswordRecovery(fn) {
  if (supabase) supabase.auth.onAuthStateChange((ev) => { if (ev === "PASSWORD_RECOVERY") fn(); });
}

// ---------- loading ----------
const LOCAL_KEY = "ret-local-db";
function loadLocal() {
  let raw = {};
  try { raw = JSON.parse(localStorage.getItem(LOCAL_KEY) || "{}"); } catch (e) {}
  for (const c of COLLS) { cache[c] = new Map(Object.entries(raw[c] || {})); }
}
function saveLocal() {
  const out = {};
  for (const c of COLLS) out[c] = Object.fromEntries(cache[c]);
  try { localStorage.setItem(LOCAL_KEY, JSON.stringify(out)); } catch (e) {}
}

async function loadRemote() {
  const { data, error } = await supabase.from(TABLE).select("coll,id,data");
  if (error) throw error;
  for (const c of COLLS) cache[c] = new Map();
  for (const r of data) if (cache[r.coll]) cache[r.coll].set(r.id, r.data);
}

let started = false;
async function start() {
  if (started) return; started = true;
  if (!supabase) { loadLocal(); COLLS.forEach(emit); return; }
  try { await loadRemote(); COLLS.forEach(emit); } catch (e) { emitError(e); }
  // Live updates from your other devices: reload when any row changes.
  let t = null;
  const reload = () => { clearTimeout(t); t = setTimeout(async () => { try { await loadRemote(); COLLS.forEach(emit); } catch (e) {} }, 400); };
  supabase.channel("tracker").on("postgres_changes", { event: "*", schema: "public", table: TABLE }, reload).subscribe();
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reload(); });
}

// ---------- writes ----------
async function put(coll, id, data) {
  cache[coll].set(id, data); emit(coll);
  if (!supabase) { saveLocal(); return; }
  const { error } = await supabase.from(TABLE).upsert({ owner: userId, coll, id, data, updated_at: new Date().toISOString() });
  if (error) { try { await loadRemote(); emit(coll); } catch (e) {} throw error; }
}
async function remove(coll, id) {
  cache[coll].delete(id); emit(coll);
  if (!supabase) { saveLocal(); return; }
  const { error } = await supabase.from(TABLE).delete().eq("coll", coll).eq("id", id);
  if (error) throw error;
}
function ref(coll, id) {
  return {
    id,
    set: (data) => put(coll, id, data),
    update: (patch) => put(coll, id, { ...(cache[coll].get(id) || {}), ...patch }),
    delete: () => remove(coll, id),
  };
}
export const db = {
  collection(coll) {
    return {
      doc: (id) => ref(coll, id || newId()),
      onSnapshot(cb, err) { const l = { cb, err }; listeners[coll].add(l); start(); if (!supabase || cache[coll].size) emit(coll); return () => listeners[coll].delete(l); },
    };
  },
  doc(path) { const [coll, id] = path.split("/"); return ref(coll, id); },
};
export const allDocs = () => Object.fromEntries(COLLS.map((c) => [c, [...cache[c].entries()].map(([id, data]) => ({ id, ...data }))]));

// ---------- photos ----------
const localPhotos = new Map(); // preview mode only: kept in memory until the page closes
const urlCache = new Map();
export async function uploadPhoto(blob, id = newId()) {
  if (!supabase) { localPhotos.set(id, URL.createObjectURL(blob)); return { id }; }
  const { error } = await supabase.storage.from(BUCKET).upload(`${userId}/${id}`, blob, { contentType: blob.type || "image/jpeg", upsert: true });
  if (error) throw error;
  return { id };
}
export async function photoUrl(id) {
  if (!supabase) return localPhotos.get(id) || null;
  const hit = urlCache.get(id);
  if (hit && hit.exp > Date.now()) return hit.url;
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(`${userId}/${id}`, 3600);
  if (error) return null;
  urlCache.set(id, { url: data.signedUrl, exp: Date.now() + 3500 * 1000 });
  return data.signedUrl;
}

// ---------- reading a bill with Claude ----------
// Calls the `read-bill` Supabase Edge Function, which holds your Anthropic API key.
// Throws {code:"not_set_up"} when the function or its key isn't there, so the app can offer
// the free route instead (share the photo to the Claude app and paste the reply back).
export async function readBillWithApi(prompt, blob, signal) {
  if (!supabase) throw Object.assign(new Error("Preview mode"), { code: "not_set_up" });
  const { data: s } = await supabase.auth.getSession();
  const image = await blobToBase64(blob);
  let res;
  try {
    res = await fetch(`${URL_}/functions/v1/read-bill`, {
      method: "POST", signal,
      headers: { "Content-Type": "application/json", apikey: KEY, Authorization: `Bearer ${s.session?.access_token}` },
      body: JSON.stringify({ prompt, image, mediaType: blob.type || "image/jpeg" }),
    });
  } catch (e) {
    if (e.name === "AbortError") throw Object.assign(e, { code: "cancelled" });
    throw Object.assign(e, { code: "network" });
  }
  const body = await res.json().catch(() => ({}));
  if (res.status === 404 || body.code === "no_key") throw Object.assign(new Error("Not set up"), { code: "not_set_up" });
  if (!res.ok) throw Object.assign(new Error(body.error || "Failed"), { code: body.code || "failed" });
  return parseJsonReply(body.text);
}

export function parseJsonReply(text) {
  const s = String(text || ""), a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) throw Object.assign(new Error("No JSON in the reply"), { code: "bad_reply" });
  try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { throw Object.assign(new Error("Bad JSON"), { code: "bad_reply" }); }
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1]);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

// Phone photos are 4–6 MB; shrink to ~2000px JPEG before storing or sending to Claude.
export async function shrinkImage(file, max = 2000, quality = 0.82) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise((r) => c.toBlob(r, "image/jpeg", quality));
    return out || file;
  } catch (e) { return file; }
}

// ---------- backup ----------
// File shape: { holdings: [{id, ...}], bills: [{id, ...}], photos: { <photoId>: "data:image/jpeg;base64,..." } }
export async function importBackup(obj, onProgress = () => {}) {
  const photos = Object.entries(obj.photos || {});
  let done = 0;
  for (const [id, dataUrl] of photos) {
    const blob = await (await fetch(dataUrl)).blob();
    await uploadPhoto(blob, id);
    onProgress(`Photos ${++done} of ${photos.length}`);
  }
  const rows = [];
  for (const c of COLLS) for (const { id, ...data } of obj[c] || []) rows.push({ coll: c, id, data });
  if (supabase) {
    const { error } = await supabase.from(TABLE).upsert(rows.map((r) => ({ owner: userId, ...r, updated_at: new Date().toISOString() })));
    if (error) throw error;
    await loadRemote();
  } else {
    for (const r of rows) cache[r.coll].set(r.id, r.data);
    saveLocal();
  }
  COLLS.forEach(emit);
  return { photos: photos.length, docs: rows.length };
}
