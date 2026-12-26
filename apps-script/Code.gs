/**
 * Top Agency Travel – backend for the website and the owner dashboard (/admin).
 * Works on its own: script.google.com > New project > paste this file > Save.
 * (It also works pasted into the Sheet: Extensions > Apps Script.)
 * Then: Deploy > New deployment > Web app > Execute as: Me, Who has access: Anyone > Deploy > Authorize.
 * The web-app link ends with /exec.
 * Dashboard password: the first time someone opens /admin, it asks to create one
 * (or set ADMIN_PASSWORD yourself in Project Settings > Script properties).
 */
var BOOK_COLS = ["timestamp","ref","trip_id","trip","trip_date","adults","children","total","currency","name","phone","email","country","hotel","notes","language","status"];
var STATUSES = ["New","Confirmed","Paid","Cancelled"];
var TRIP_EDITABLE = ["active","popular","price","currency","unit","category","destination","duration","image","images","title_en","title_ar","place_en","length_en","highlights_en","deleted"];
var PHOTO_FOLDER = "Top Agency Travel – Photos";
/* Trips sheet: "image" = the main photo (cover); "images" = the extra photos, separated by | */

function doGet(e) {
  var a = (e && e.parameter && e.parameter.a) || "";
  if (a === "trips") return out_({ trips: readTrips_() });
  return out_({ ok: true });
}

function doPost(e) {
  var d;
  try { d = JSON.parse(e.postData.contents); } catch (err) { return out_({ error: "bad_request" }); }
  if (d && d.admin) return admin_(d);
  return addBooking_(d || {});
}

/* ---------- public: booking from the website ---------- */
function addBooking_(d) {
  var ref = String(d.ref || "");
  if (!/^TAT-[A-Z0-9]{5}$/.test(ref)) return out_({ error: "bad_ref" });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = sheet_("Bookings");
    var last = sh.getLastRow();
    if (last > 1) {
      var refs = sh.getRange(2, 2, last - 1, 1).getDisplayValues();
      for (var i = 0; i < refs.length; i++) if (refs[i][0] === ref) return out_({ ok: true, dup: true });
    }
    var row = BOOK_COLS.map(function (k) {
      if (k === "timestamp") return new Date();
      if (k === "status") return "New";
      if (k === "adults" || k === "children" || k === "total") { var n = Number(d[k]); return isFinite(n) ? n : 0; }
      if (k === "trip_date") return "'" + String(d[k] || "").slice(0, 10);
      return safe_(d[k]);
    });
    sh.appendRow(row);
    sh.getRange(sh.getLastRow(), 1).setNumberFormat("yyyy-mm-dd hh:mm");
    return out_({ ok: true });
  } finally { lock.releaseLock(); }
}

/* ---------- owner dashboard ---------- */
function admin_(d) {
  var props = PropertiesService.getScriptProperties();
  var pass = props.getProperty("ADMIN_PASSWORD");
  if (!pass) {
    // First use: the dashboard creates the password once. After that this branch never runs.
    if (d.admin === "setup") {
      var np = String(d.newPass || "");
      if (np.length < 6) return out_({ error: "short_password" });
      var lock = LockService.getScriptLock();
      lock.waitLock(20000);
      try {
        if (props.getProperty("ADMIN_PASSWORD")) return out_({ error: "already_set" });
        props.setProperty("ADMIN_PASSWORD", np);
        return out_({ ok: true });
      } finally { lock.releaseLock(); }
    }
    return out_({ error: "no_password_set" });
  }
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get("fails") || 0);
  if (fails >= 20) return out_({ error: "locked" });
  if (String(d.pass || "") !== pass) {
    cache.put("fails", String(fails + 1), 600);
    Utilities.sleep(1500);
    return out_({ error: "wrong_password" });
  }
  var a = d.admin;
  if (a === "login") return out_({ ok: true });
  if (a === "data") return out_({ ok: true, bookings: readBookings_(), trips: readTrips_() });
  if (a === "status") return setStatus_(String(d.ref || ""), String(d.status || ""));
  if (a === "trip") return saveTrip_(d.trip || {});
  if (a === "photo") return savePhoto_(String(d.id || ""), String(d.data || ""));
  return out_({ error: "unknown_action" });
}

function readBookings_() {
  var sh = sheet_("Bookings");
  var v = sh.getDataRange().getDisplayValues();
  var head = v[0], rows = [];
  for (var i = 1; i < v.length; i++) {
    if (!v[i][1]) continue;
    var o = {};
    head.forEach(function (h, j) { o[h] = v[i][j]; });
    o.status = o.status || "New";
    rows.push(o);
  }
  return rows.reverse();
}

function readTrips_() {
  var v = sheet_("Trips").getDataRange().getDisplayValues();
  var head = v[0], rows = [];
  for (var i = 1; i < v.length; i++) {
    if (!v[i][0]) continue;
    var o = {};
    head.forEach(function (h, j) { if (h) o[h] = v[i][j]; });
    rows.push(o);
  }
  return rows;
}

function setStatus_(ref, status) {
  if (STATUSES.indexOf(status) < 0) return out_({ error: "bad_status" });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = sheet_("Bookings");
    var last = sh.getLastRow();
    if (last < 2) return out_({ error: "not_found" });
    var refs = sh.getRange(2, 2, last - 1, 1).getDisplayValues();
    for (var i = 0; i < refs.length; i++) {
      if (refs[i][0] === ref) {
        sh.getRange(i + 2, BOOK_COLS.indexOf("status") + 1).setValue(status);
        return out_({ ok: true });
      }
    }
    return out_({ error: "not_found" });
  } finally { lock.releaseLock(); }
}

function saveTrip_(t) {
  var id = String(t.id || "").trim();
  if (!/^[a-z0-9-]{2,60}$/.test(id)) return out_({ error: "bad_id" });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = sheet_("Trips");
    var data = sh.getDataRange().getDisplayValues();
    var head = data[0];
    TRIP_EDITABLE.forEach(function (k) {
      if (t[k] !== undefined && head.indexOf(k) < 0) {
        head.push(k);
        sh.getRange(1, head.length).setValue(k);
        for (var r = 1; r < data.length; r++) data[r].push("");
      }
    });
    var rowIdx = -1;
    for (var i = 1; i < data.length; i++) if (data[i][0] === id) { rowIdx = i; break; }
    var row = rowIdx > 0 ? data[rowIdx].slice() : head.map(function () { return ""; });
    head.forEach(function (h, j) {
      if (h === "id") row[j] = id;
      else if (TRIP_EDITABLE.indexOf(h) >= 0 && t[h] !== undefined) row[j] = h === "price" ? String(Number(t[h]) || 0) : safe_(t[h], h === "images" ? 5000 : 600);
    });
    if (rowIdx > 0) sh.getRange(rowIdx + 1, 1, 1, row.length).setValues([row]);
    else sh.appendRow(row);
    return out_({ ok: true });
  } finally { lock.releaseLock(); }
}

/* Saves an uploaded trip photo to Google Drive (folder "Top Agency Travel – Photos"),
   makes it viewable by link so the website can show it, and returns its address. */
function savePhoto_(id, data) {
  if (!/^[a-z0-9-]{2,60}$/.test(id)) return out_({ error: "bad_id" });
  var m = data.match(/^data:(image\/(jpeg|png|webp));base64,([A-Za-z0-9+\/=]+)$/);
  if (!m || data.length > 8000000) return out_({ error: "bad_image" });
  var folders = DriveApp.getFoldersByName(PHOTO_FOLDER);
  var folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(PHOTO_FOLDER);
  var ext = m[2] === "jpeg" ? "jpg" : m[2];
  var file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(m[3]), m[1], id + "-" + Date.now() + "." + ext));
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return out_({ ok: true, url: "https://drive.google.com/thumbnail?id=" + file.getId() + "&sz=w1600" });
}

/* ---------- helpers ---------- */
// The dashboard Sheet "Top Agency Travel – Dashboard". Opening it by id lets this script run on its own
// (created at script.google.com) or inside the Sheet (Extensions > Apps Script); both work.
var SHEET_ID = "1ErPrNSowYdRar-Ekt8l8TU5vYJcb5Sli7iGYbJ32vWE";
var SS_ = null;
function sheet_(name) { SS_ = SS_ || SpreadsheetApp.openById(SHEET_ID); return SS_.getSheetByName(name); }
function safe_(v, max) {
  var s = String(v == null ? "" : v).slice(0, max || 600);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
