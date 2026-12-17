/**
 * Top Agency Travel – backend for the website and the owner dashboard (/admin).
 * Paste this whole file into the Google Sheet "Top Agency Travel – Dashboard":
 *   Extensions > Apps Script > replace everything in Code.gs > Save.
 * Then: Project Settings > Script properties > add ADMIN_PASSWORD (the dashboard password).
 * Then: Deploy > New deployment > Web app > Execute as: Me, Who has access: Anyone > Deploy.
 * The web-app link ends with /exec.
 */
var BOOK_COLS = ["timestamp","ref","trip_id","trip","trip_date","adults","children","total","currency","name","phone","email","country","hotel","notes","language","status"];
var STATUSES = ["New","Confirmed","Paid","Cancelled"];
var TRIP_EDITABLE = ["active","popular","price","currency","unit","category","destination","duration","image","title_en","title_ar","place_en","length_en","highlights_en"];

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
  if (!pass) return out_({ error: "no_password_set" });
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
    var rowIdx = -1;
    for (var i = 1; i < data.length; i++) if (data[i][0] === id) { rowIdx = i; break; }
    var row = rowIdx > 0 ? data[rowIdx].slice() : head.map(function () { return ""; });
    head.forEach(function (h, j) {
      if (h === "id") row[j] = id;
      else if (TRIP_EDITABLE.indexOf(h) >= 0 && t[h] !== undefined) row[j] = h === "price" ? String(Number(t[h]) || 0) : safe_(t[h]);
    });
    if (rowIdx > 0) sh.getRange(rowIdx + 1, 1, 1, row.length).setValues([row]);
    else sh.appendRow(row);
    return out_({ ok: true });
  } finally { lock.releaseLock(); }
}

/* ---------- helpers ---------- */
function sheet_(name) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name); }
function safe_(v) {
  var s = String(v == null ? "" : v).slice(0, 600);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
