// Events (Node). Mirrored in src/php/Plugin.php; both must write identical bytes.
import { randomBytes } from "node:crypto";

const DAY = 86400000;
const STATUSES = ["scheduled", "tentative", "cancelled", "postponed"];
const MAX_NODES = 50;
const KEEP_PAST_DAYS = 365;
const text = (v) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const bad = (status, error) => ({ status, body: { error } });

// ---- times: said in a zone ("2027-01-15 18:00"), kept as UTC ISO date-times; an all-day event keeps plain dates ----
const wall = (ms, zone) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};
// named zones only: PHP also knows offsets and abbreviations, which name no place's clock changes
const known = (zone) => {
  if (!/^(UTC|[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+)$/.test(zone)) return false;
  try { wall(0, zone); return true; } catch { return false; }
};
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
/** What was written for a time: null for nothing, undefined for something that is no time, a date, or a UTC date-time. */
function when(value, zone) {
  const s = text(value);
  if (s === "") return null;
  if (isDate(s)) return s;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})?$/.exec(s);
  if (!m || !isDate(m[1]) || +m[2] > 23 || +m[3] > 59 || +(m[4] || 0) > 59) return undefined;
  const utc = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4] || "00"}Z`);
  let at = utc;
  if (m[5] && m[5] !== "Z") at = utc - (m[5][0] === "-" ? -1 : 1) * (+m[5].slice(1, 3) * 60 + +m[5].slice(4)) * 60000;
  // the zone's offset at that moment: twice, because the first guess may fall on the other side of a clock change
  else if (!m[5]) for (let i = 0; i < 2; i++) at = utc - (Date.parse(`${wall(at - (at % 60000), zone).replace(" ", "T")}:00Z`) - (at - (at % 60000)));
  return new Date(at).toISOString();
}
const nextDay = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
const startMs = (e) => Date.parse(isDate(e.start) ? when(`${e.start} 00:00`, e.timeZone) : e.start);
/** When it is over: its end, the end of its last day, or its start when no end is known. */
const endMs = (e) => (isDate(e.start) ? Date.parse(when(`${nextDay(e.end || e.start)} 00:00`, e.timeZone)) : Date.parse(e.end || e.start));
const said = (t, zone) => (!t ? "" : isDate(t) ? t : wall(Date.parse(t), zone));

const zoneOf = (ctx) => { const z = text(ctx.settings.timeZone); return known(z) ? z : "UTC"; };
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const newId = (ctx, kind) => `${kind}-${ctx.now().toString(36)}-${randomBytes(6).toString("hex")}`;

/** Events in time order with their venue in place of its uuid. */
async function views(ctx) {
  const venues = Object.fromEntries((await ctx.entities.list("venue")).map((v) => [v.uuid, v]));
  return (await ctx.entities.list("event"))
    .map((e) => view(e, venues))
    .sort((a, b) => startMs(a) - startMs(b) || order(a.title, b.title) || order(a.uuid, b.uuid));
}
function view(e, venues) {
  const v = venues[e.venue];
  return {
    uuid: e.uuid, title: e.title, start: e.start, end: e.end || "", allDay: isDate(e.start), timeZone: e.timeZone, status: e.status,
    venue: v ? { uuid: v.uuid, name: v.name, room: v.room || "", address: v.address || "", mapUrl: v.mapUrl || "" } : null,
    category: e.category || "", group: e.group || "", page: e.page || "", description: e.description || "", sequence: e.sequence || 0, updated: e.updated,
  };
}
const venueLine = (v) => (v ? [v.name, v.room, v.address].filter(Boolean).join(", ") : "");

// ---- iCalendar (RFC 5545) ----
const icsText = (s) => String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");
/** A line is at most 75 bytes; a longer one goes on after a space, never cut inside a character. */
function fold(line) {
  let out = "";
  let bytes = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (bytes + n > 75) { out += "\r\n "; bytes = 1; }
    out += ch;
    bytes += n;
  }
  return out;
}
const icsTime = (iso) => iso.replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");
function calendar(events, name, host, links) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//HAXcms//Events//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${icsText(name)}`, "REFRESH-INTERVAL;VALUE=DURATION:PT6H", "X-PUBLISHED-TTL:PT6H"];
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${icsText(e.uuid)}@${host}`, `DTSTAMP:${icsTime(e.updated)}`, `SEQUENCE:${e.sequence}`);
    if (e.allDay) lines.push(`DTSTART;VALUE=DATE:${e.start.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${nextDay(e.end || e.start).replace(/-/g, "")}`);
    else { lines.push(`DTSTART:${icsTime(e.start)}`); if (e.end) lines.push(`DTEND:${icsTime(e.end)}`); }
    lines.push(`SUMMARY:${icsText(e.status === "postponed" ? `Postponed: ${e.title}` : e.title)}`);
    // iCalendar has no "postponed": tentative is its nearest
    lines.push(`STATUS:${{ scheduled: "CONFIRMED", cancelled: "CANCELLED" }[e.status] || "TENTATIVE"}`);
    if (e.venue) lines.push(`LOCATION:${icsText(venueLine(e.venue))}`);
    if (e.description) lines.push(`DESCRIPTION:${icsText(e.description)}`);
    if (e.category) lines.push(`CATEGORIES:${icsText(e.category)}`);
    if (links[e.page]) lines.push(`URL:${links[e.page]}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR", "");
  return lines.map(fold).join("\r\n");
}

/** A name as part of a file name, with a short hash when it lost something on the way or another name has the plain one. */
function slug(name, hashed = false) {
  const low = name.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const s = low.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40).replace(/-$/, "");
  if (!hashed && s === low.replace(/ /g, "-")) return s;
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(name)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return `${s ? `${s}-` : ""}${h.toString(16).padStart(8, "0")}`;
}

/** Pages a visitor can open, as id -> address. A link to any other would give away a page that is not published. */
async function pageLinks(ctx) {
  return Object.fromEntries((await ctx.entities.list("page", { listed: true })).map((p) => [p.id, ctx.site.url + String(p.slug || p.id).replace(/^\/+/, "")]));
}

/** Write events.json and every calendar. Called after each change and on a rebuild, so they never lag behind. */
async function writeFiles(ctx) {
  const since = ctx.now() - KEEP_PAST_DAYS * DAY;
  const events = (await views(ctx)).filter((e) => endMs(e) >= since);
  const site = (await ctx.entities.get("site")) || {};
  const title = text(site.title) || "Events";
  const links = await pageLinks(ctx);
  const host = String(ctx.site.id);
  const feeds = [];
  const kept = await ctx.storage.read("feeds");
  const before = Array.isArray(kept) ? kept : [];
  for (const kind of ["group", "category"]) {
    for (const name of [...new Set(events.map((e) => e[kind]).filter(Boolean))].sort(order)) {
      // an address people subscribed to never changes, and never becomes another group's
      const had = before.find((f) => f.kind === kind && f.name === name);
      const plain = `events-${kind}-${slug(name)}.ics`;
      feeds.push(had || { kind, name, file: [...before, ...feeds].some((f) => f.file === plain) ? `events-${kind}-${slug(name, true)}.ics` : plain });
    }
  }
  const all = [...feeds, ...before.filter((f) => !feeds.some((g) => g.file === f.file))];
  if (JSON.stringify(all) !== JSON.stringify(before)) await ctx.storage.write("feeds", all);
  await ctx.files.writeManaged("events.ics", calendar(events, title, host, links));
  for (const f of all) await ctx.files.writeManaged(f.file, calendar(events.filter((e) => e[f.kind] === f.name), `${title}: ${f.name}`, host, links));
  await ctx.files.writeManaged("events.json", JSON.stringify({ timeZone: zoneOf(ctx), feeds: [{ kind: "all", name: "", file: "events.ics" }, ...feeds], events: events.map((e) => ({ ...e, link: links[e.page] ? links[e.page].slice(ctx.site.url.length) : "" })) }));
}

/** One event or venue as it will be kept, or a message saying what is wrong. The rules every writer is held to. */
async function checked(ctx, kind, r, previous) {
  const limit = (k, max) => text(r[k]).slice(0, max);
  if (kind === "venue") {
    const v = { uuid: String(r.uuid), name: limit("name", 200), room: limit("room", 100), address: limit("address", 300), mapUrl: limit("mapUrl", 1000) };
    if (!v.name) return { message: "Give the venue a name" };
    if (v.mapUrl && !/^https?:\/\/[^\s"'<>]+$/i.test(v.mapUrl)) return { message: "A map link starts with http:// or https://" };
    const same = (x) => `${x.name}|${x.room || ""}`.toLowerCase();
    if ((await ctx.entities.list("venue")).some((x) => x.uuid !== v.uuid && same(x) === same(v))) return { message: "That venue is already there", status: 409 };
    return { record: v };
  }
  const zone = text(r.timeZone) || zoneOf(ctx);
  if (!known(zone)) return { message: `"${zone.slice(0, 60)}" is not a time zone; use one like America/New_York` };
  const start = when(r.start, zone);
  const end = when(r.end, zone);
  if (!text(r.title)) return { message: "Give the event a title" };
  if (!start) return { message: "Write the start like 2027-01-15 18:00, or 2027-01-15 for an all-day event" };
  if (end === undefined) return { message: "Write the end like 2027-01-15 20:00, or leave it empty" };
  if (end && isDate(end) !== isDate(start)) return { message: "Write the start and the end the same way, both with a time or both without" };
  if (end && end < start) return { message: "The end is before the start" };
  const status = text(r.status) || "scheduled";
  if (!STATUSES.includes(status)) return { message: `A status is one of ${STATUSES.join(", ")}` };
  const venue = text(r.venue);
  if (venue && !(await ctx.entities.get("venue", venue))) return { message: "That venue is not one of this site's" };
  const page = text(r.page);
  // a page deleted since is no reason to refuse another change
  if (page && page !== (previous || {}).page && !(await ctx.entities.get("page", page))) return { message: "That page is not one of this site's" };
  return {
    record: {
      uuid: String(r.uuid), title: limit("title", 200), start, end: end || "", timeZone: zone, status, venue, category: limit("category", 100), group: limit("group", 100), page,
      description: limit("description", 5000), sequence: previous ? (Number(previous.sequence) || 0) + 1 : 0, updated: new Date(ctx.now()).toISOString(),
    },
  };
}
async function guard(ctx) {
  const c = await checked(ctx, ctx.entityType, ctx.subject, ctx.previous);
  return c.record || ctx.veto(c.message, c.status || 422);
}
async function save(ctx, kind, record) {
  const r = await ctx.entities.save(kind, record);
  return r.veto ? bad(r.veto.status || 422, r.veto.message) : r.record;
}
const FIELDS = {
  event: ["title", "start", "end", "timeZone", "status", "venue", "category", "group", "page", "description"],
  venue: ["name", "room", "address", "mapUrl"],
};
const picked = (kind, body) => Object.fromEntries(FIELDS[kind].filter((k) => body && body[k] !== undefined && body[k] !== null).map((k) => [k, text(body[k])]));
async function create(ctx, kind, body) {
  // start and title are asked for in the hook's words, so an empty one is passed on
  const base = kind === "event" ? { title: "", start: "" } : { name: "" };
  return save(ctx, kind, { uuid: newId(ctx, kind), ...base, ...picked(kind, body) });
}
async function update(ctx, kind, id, body) {
  const now = await ctx.entities.get(kind, String(id));
  if (!now) return bad(404, `No such ${kind}`);
  return save(ctx, kind, { ...now, ...picked(kind, body) });
}
async function remove(ctx, kind, id) {
  if (!(await ctx.entities.get(kind, String(id)))) return bad(404, `No such ${kind}`);
  const r = await ctx.entities.delete(kind, String(id));
  return r && r.veto ? bad(r.veto.status || 409, r.veto.message) : { deleted: true };
}
/** "event:<uuid>" and "venue:<uuid>": how the screen names its rows. */
const rowOf = (v) => { const m = /^(event|venue):(.+)$/.exec(text(v)); return m ? { kind: m[1], id: m[2] } : null; };
const idsOf = (req) => (req.body && Array.isArray(req.body.ids) ? req.body.ids : []).map(rowOf).filter(Boolean);

const plugin = {
  hooks: {
    /**
     * Implements hook config.before.save.
     *
     * Refuses a time zone that is not a known one.
     *
     * @param {object} ctx  ctx.subject: the settings being saved (values).
     * @returns {Promise<object>}  the settings, or a veto.
     */
    "config.before.save": async (ctx) => {
      const z = text(ctx.subject.values.timeZone);
      return z && !known(z) ? ctx.veto(`"${z}" is not a time zone; use one like America/New_York`, 422) : ctx.subject;
    },
    /**
     * Implements hook config.after.save.
     *
     * Writes the files again, which name the site's time zone.
     *
     * @param {object} ctx
     * @returns {Promise<void>}
     */
    "config.after.save": async (ctx) => { if (ctx.site) await writeFiles(ctx); },
    /**
     * Implements hook entity.before.create.
     *
     * Holds a new event or venue to the rules, whoever writes it: a title and a real time, an end that is not before the
     * start, a known zone, status, venue and page; a venue's name only once.
     *
     * @param {object} ctx  ctx.subject: the record; ctx.entityType: event or venue.
     * @returns {Promise<object>}  the record as it is kept, or a veto.
     */
    "entity.before.create": guard,
    /**
     * Implements hook entity.before.update.
     *
     * The same rules for a change; an event's sequence goes up, so subscribed calendars take the newer version.
     *
     * @param {object} ctx  ctx.subject: the record as changed; ctx.previous: as stored.
     * @returns {Promise<object>}  the record as it is kept, or a veto.
     */
    "entity.before.update": guard,
    /**
     * Implements hook entity.before.delete.
     *
     * Keeps a venue that events still name.
     *
     * @param {object} ctx  ctx.subject: the venue.
     * @returns {Promise<object>}  the venue, or a veto.
     */
    "entity.before.delete": async (ctx) => {
      const n = (await ctx.entities.list("event")).filter((e) => e.venue === ctx.subject.uuid).length;
      return n ? ctx.veto(`${n} ${n === 1 ? "event uses" : "events use"} this venue`, 409) : ctx.subject;
    },
    /**
     * Implements hook entity.after.create.
     *
     * Writes the files again after an event or a venue was added.
     *
     * @param {object} ctx
     * @returns {Promise<void>}
     */
    "entity.after.create": async (ctx) => writeFiles(ctx),
    /**
     * Implements hook entity.after.update.
     *
     * Writes the files again after an event or a venue changed.
     *
     * @param {object} ctx
     * @returns {Promise<void>}
     */
    "entity.after.update": async (ctx) => writeFiles(ctx),
    /**
     * Implements hook entity.after.delete.
     *
     * Writes the files again after an event or a venue was deleted.
     *
     * @param {object} ctx
     * @returns {Promise<void>}
     */
    "entity.after.delete": async (ctx) => writeFiles(ctx),
    /**
     * Implements hook rebuild.after.
     *
     * Writes events.json and the calendars with everything else the site generates, static publishes included.
     *
     * @param {object} ctx
     * @returns {Promise<void>}
     */
    "rebuild.after": async (ctx) => { if (ctx.site) await writeFiles(ctx); },
    /**
     * Implements hook describe.before.
     *
     * Adds a schema.org Event for each coming event the page is about or shows in an event-schedule block. Tentative
     * events are left out: they are not announced as happening.
     *
     * @param {object} ctx  ctx.subject: { page: { id, slug } or null, graph }.
     * @returns {Promise<object|undefined>}  the subject with the events added.
     */
    "describe.before": async (ctx) => {
      const s = ctx.subject;
      if (!s.page) return undefined;
      const page = await ctx.entities.get("page", s.page.id);
      const blocks = [];
      for (const m of String((page && page.content) || "").matchAll(/<event-schedule\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
        const attr = (name) => { const a = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(m[1]); return a ? (a[1] ?? a[2]).replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim() : ""; };
        blocks.push({ group: attr("group"), category: attr("category"), event: attr("event") });
      }
      const now = ctx.now();
      const shown = (e) => e.page === s.page.id || blocks.some((b) => (b.event ? b.event === e.uuid : (!b.group || b.group === e.group) && (!b.category || b.category === e.category)));
      const events = (await views(ctx)).filter((e) => e.status !== "tentative" && endMs(e) >= now && shown(e)).slice(0, MAX_NODES);
      if (!events.length) return undefined;
      const links = await pageLinks(ctx);
      const status = { scheduled: "EventScheduled", cancelled: "EventCancelled", postponed: "EventPostponed" };
      for (const e of events) {
        const node = { "@type": "Event", "@id": `${ctx.site.url}#event-${e.uuid}`, name: e.title, startDate: e.start, eventStatus: `https://schema.org/${status[e.status]}` };
        if (e.end) node.endDate = e.end;
        if (e.description) node.description = e.description;
        if (e.venue) node.location = { "@type": "Place", name: [e.venue.name, e.venue.room].filter(Boolean).join(", "), address: e.venue.address || e.venue.name };
        if (links[e.page]) node.url = links[e.page];
        s.graph.push(node);
      }
      return s;
    },
  },
  operations: {
    /**
     * Implements operation eventsList.
     *
     * Events in time order with their venues: from now on, or between from and to; one group or category when asked.
     *
     * @param {object} ctx
     * @param {object} req  req.query { from, to, group, category, limit }.
     * @returns {Promise<object>}  { timeZone, total, events }.
     */
    async eventsList(ctx, req) {
      const q = req.query || {};
      const zone = zoneOf(ctx);
      const from = when(q.from, zone);
      const to = when(q.to, zone);
      if (from === undefined || to === undefined) return bad(422, "Write from and to like 2027-01-15 or 2027-01-15 18:00");
      const ms = (t) => Date.parse(isDate(t) ? when(`${t} 00:00`, zone) : t);
      const after = from ? ms(from) : ctx.now();
      const found = (await views(ctx)).filter((e) => endMs(e) >= after && (!to || startMs(e) < ms(to)) && (!text(q.group) || e.group === text(q.group)) && (!text(q.category) || e.category === text(q.category)));
      const limit = Math.min(500, Math.max(1, Math.trunc(Number(q.limit)) || 50));
      return { timeZone: zone, total: found.length, events: found.slice(0, limit) };
    },
    /**
     * Implements operation eventsGet.
     *
     * One event with its venue.
     *
     * @param {object} ctx
     * @param {object} req  req.params.id.
     * @returns {Promise<object>}  the event, or a 404 response.
     */
    async eventsGet(ctx, req) {
      const e = (await views(ctx)).find((x) => x.uuid === req.params.id);
      return e ? { status: 200, body: e } : bad(404, "No such event");
    },
    /**
     * Implements operation eventsCreate.
     *
     * Adds an event.
     *
     * @param {object} ctx
     * @param {object} req  req.body: the event's fields.
     * @returns {Promise<object>}  the stored event, or a 422 response.
     */
    eventsCreate: async (ctx, req) => answer(await create(ctx, "event", req.body)),
    /**
     * Implements operation eventsUpdate.
     *
     * Changes an event; fields left out stay as they are.
     *
     * @param {object} ctx
     * @param {object} req  req.params.id, req.body.
     * @returns {Promise<object>}  the stored event, or a 404/422 response.
     */
    eventsUpdate: async (ctx, req) => answer(await update(ctx, "event", req.params.id, req.body)),
    /**
     * Implements operation eventsCancel.
     *
     * Marks an event cancelled. It stays in the calendars, so people who subscribed see that it is off.
     *
     * @param {object} ctx
     * @param {object} req  req.params.id.
     * @returns {Promise<object>}  the stored event, or a 404 response.
     */
    eventsCancel: async (ctx, req) => answer(await update(ctx, "event", req.params.id, { status: "cancelled" })),
    /**
     * Implements operation eventsDelete.
     *
     * Deletes an event.
     *
     * @param {object} ctx
     * @param {object} req  req.params.id.
     * @returns {Promise<object>}  { deleted: true }, or a 404 response.
     */
    eventsDelete: async (ctx, req) => remove(ctx, "event", req.params.id),
    /**
     * Implements operation eventsVenues.
     *
     * The site's venues by name.
     *
     * @param {object} ctx
     * @returns {Promise<object>}  { venues }.
     */
    eventsVenues: async (ctx) => ({ venues: await venuesByName(ctx) }),
    /**
     * Implements operation eventsVenueCreate.
     *
     * Adds a venue.
     *
     * @param {object} ctx
     * @param {object} req  req.body { name, room, address, mapUrl }.
     * @returns {Promise<object>}  the stored venue, or a 409/422 response.
     */
    eventsVenueCreate: async (ctx, req) => answer(await create(ctx, "venue", req.body)),
    /**
     * Implements operation eventsVenueUpdate.
     *
     * Changes a venue, and with it every event held there.
     *
     * @param {object} ctx
     * @param {object} req  req.params.id, req.body.
     * @returns {Promise<object>}  the stored venue, or a 404/409/422 response.
     */
    eventsVenueUpdate: async (ctx, req) => answer(await update(ctx, "venue", req.params.id, req.body)),
    /**
     * Implements operation eventsVenueDelete.
     *
     * Deletes a venue no event uses.
     *
     * @param {object} ctx
     * @param {object} req  req.params.id.
     * @returns {Promise<object>}  { deleted: true }, or a 404/409 response.
     */
    eventsVenueDelete: async (ctx, req) => remove(ctx, "venue", req.params.id),
    /**
     * Implements operation eventsScreen.
     *
     * The screen Configure opens: a form for one event or venue, and the events and venues the site has.
     *
     * @param {object} ctx
     * @param {object} req  req.query { edit, page, pageSize }: edit is "venue", "event:<uuid>" or "venue:<uuid>".
     * @returns {Promise<object>}  a screen document (schema/admin-screen.schema.json).
     */
    async eventsScreen(ctx, req) {
      const q = req.query || {};
      const zone = zoneOf(ctx);
      const venues = await venuesByName(ctx);
      const events = await views(ctx);
      const now = ctx.now();
      // what is coming first, then what is over, latest first
      const listed = [...events.filter((e) => endMs(e) >= now), ...events.filter((e) => endMs(e) < now).reverse()];
      const row = rowOf(q.edit);
      const record = row ? (row.kind === "event" ? events : venues).find((x) => x.uuid === row.id) : null;
      const kind = record ? row.kind : text(q.edit) === "venue" ? "venue" : "event";
      const edit = record ? `${kind}:${record.uuid}` : kind === "venue" ? "venue" : "";
      const venueName = (v) => [v.name, v.room].filter(Boolean).join(", ");
      const choose = { property: "edit", title: "Working on", description: "Choose, then apply, to open another one", inputMethod: "select", options: Object.fromEntries([["", "A new event"], ["venue", "A new venue"], ...listed.map((e) => [`event:${e.uuid}`, `${e.title}, ${said(e.start, e.timeZone)}`]), ...venues.map((v) => [`venue:${v.uuid}`, `Venue: ${venueName(v)}`])]) };
      const field = (property, title, description = "", options = null) => ({ property, title, ...(description ? { description } : {}), inputMethod: options ? "select" : "textfield", ...(options ? { options } : {}) });
      let fields;
      let values;
      if (kind === "venue") {
        const v = record || {};
        fields = [choose, field("name", "Name"), field("room", "Room, field or sheet"), field("address", "Address"), field("mapUrl", "Map link")];
        values = { edit, name: v.name || "", room: v.room || "", address: v.address || "", mapUrl: v.mapUrl || "" };
      } else {
        const e = record || { status: "scheduled", timeZone: zone };
        fields = [
          choose, field("title", "Title"),
          field("start", "Start", "Such as 2027-01-15 18:00, or 2027-01-15 for all day"),
          field("end", "End", "The same way; empty when not known"),
          field("timeZone", "Time zone", "Such as America/New_York"),
          field("venue", "Venue", "", Object.fromEntries([["", "None"], ...venues.map((v) => [v.uuid, venueName(v)])])),
          field("status", "Status", "", { scheduled: "Scheduled", tentative: "Tentative", cancelled: "Cancelled", postponed: "Postponed" }),
          field("group", "Group", "A team, section or track; each gets its own calendar"),
          field("category", "Category", "Such as Practice or Workshop"),
          field("page", "Page about it", "", Object.fromEntries([["", "None"], ...(await ctx.entities.list("page")).map((p) => [p.id, p.title || p.id])])),
          field("description", "Description"),
        ];
        values = { edit, title: e.title || "", start: said(e.start, e.timeZone), end: said(e.end, e.timeZone), timeZone: e.timeZone, venue: e.venue ? e.venue.uuid : "", status: e.status, group: e.group || "", category: e.category || "", page: e.page || "", description: e.description || "" };
      }
      const pageSize = Math.min(100, Math.max(1, Math.trunc(Number(q.pageSize)) || 25));
      const page = Math.min(Math.max(1, Math.ceil(listed.length / pageSize)), Math.max(1, Math.trunc(Number(q.page)) || 1));
      const uses = (v) => events.filter((e) => e.venue && e.venue.uuid === v.uuid).length;
      const rowAction = { label: "Edit", icon: "icons:create", param: "edit" };
      return {
        title: "Events",
        description: `New events are in ${zone} unless you say otherwise. People can subscribe to events.ics in their own calendar.`,
        query: { edit, page, pageSize },
        blocks: [
          { type: "filters", fields, values },
          { type: "actions", items: [{ id: "save", label: record ? `Save ${kind}` : `Add ${kind}`, icon: "icons:save", variant: "primary", operation: "eventsScreenSave", filters: true, body: { edit } }] },
          {
            type: "table", caption: "Events", rowKey: "id", select: true, rowAction, empty: "No events yet.",
            columns: [{ key: "title", label: "Event" }, { key: "start", label: "Starts" }, { key: "end", label: "Ends" }, { key: "zone", label: "Time zone" }, { key: "venue", label: "Venue" }, { key: "group", label: "Group" }, { key: "status", label: "Status" }],
            rows: listed.slice((page - 1) * pageSize, page * pageSize).map((e) => ({ id: `event:${e.uuid}`, title: e.title, start: said(e.start, e.timeZone), end: said(e.end, e.timeZone), zone: e.timeZone, venue: e.venue ? venueName(e.venue) : "", group: e.group, status: endMs(e) < now ? `${e.status}, over` : e.status })),
            paging: { page, pageSize, total: listed.length, pageSizes: [25, 50, 100] },
          },
          {
            type: "table", caption: "Venues", rowKey: "id", select: true, rowAction, empty: "No venues yet.",
            columns: [{ key: "name", label: "Venue" }, { key: "room", label: "Room" }, { key: "address", label: "Address" }, { key: "events", label: "Events", kind: "number" }],
            rows: venues.map((v) => ({ id: `venue:${v.uuid}`, name: v.name, room: v.room || "", address: v.address || "", events: uses(v) })),
          },
          { type: "actions", items: [
            { id: "cancel", label: "Cancel events", icon: "notification:event-busy", operation: "eventsScreenCancel", selection: "required" },
            { id: "delete", label: "Delete", icon: "icons:delete", variant: "danger", operation: "eventsScreenDelete", selection: "required", confirm: "Delete what is checked? An event people may have in their calendars is better cancelled, so they see it is off." },
          ] },
        ],
      };
    },
    /**
     * Implements operation eventsScreenSave.
     *
     * Saves the screen's form: a new event or venue, or changes to the one that is open.
     *
     * @param {object} ctx
     * @param {object} req  req.body { edit: what the form was drawn for, filters: its values }.
     * @returns {Promise<object>}  { message }, or a 404/409/422 response.
     */
    async eventsScreenSave(ctx, req) {
      const b = req.body || {};
      const f = b.filters && typeof b.filters === "object" ? b.filters : {};
      // choosing another one does not load it until it is applied: these values are not that one's
      if (text(f.edit) !== text(b.edit)) return bad(409, "Apply your choice under Working on first, then save");
      const row = rowOf(b.edit);
      const kind = row ? row.kind : text(b.edit) === "venue" ? "venue" : "event";
      const r = row ? await update(ctx, kind, row.id, f) : await create(ctx, kind, f);
      if (r.body) return r;
      return { message: `${kind === "event" ? "Event" : "Venue"} ${row ? "saved" : "added"}` };
    },
    /**
     * Implements operation eventsScreenCancel.
     *
     * Marks the events checked on the screen as cancelled.
     *
     * @param {object} ctx
     * @param {object} req  req.body.ids: row ids.
     * @returns {Promise<object>}  { message }.
     */
    async eventsScreenCancel(ctx, req) {
      let n = 0;
      for (const { kind, id } of idsOf(req)) if (kind === "event" && !(await update(ctx, kind, id, { status: "cancelled" })).body) n++;
      return { message: `Cancelled ${n} ${n === 1 ? "event" : "events"}` };
    },
    /**
     * Implements operation eventsScreenDelete.
     *
     * Deletes the events and venues checked on the screen; a venue that events still use stays.
     *
     * @param {object} ctx
     * @param {object} req  req.body.ids: row ids.
     * @returns {Promise<object>}  { message }.
     */
    async eventsScreenDelete(ctx, req) {
      let n = 0;
      let kept = 0;
      // events first, so a venue checked with its last event can go
      for (const { kind, id } of idsOf(req).sort((a, b) => order(a.kind, b.kind))) {
        const r = await remove(ctx, kind, id);
        if (r.deleted) n++;
        else if (r.status === 409) kept++;
      }
      return { message: `Deleted ${n}${kept ? `. Kept ${kept} ${kept === 1 ? "venue" : "venues"} that events use` : ""}` };
    },
  },
};
async function venuesByName(ctx) {
  return (await ctx.entities.list("venue")).sort((a, b) => order(a.name.toLowerCase(), b.name.toLowerCase()) || order(a.room || "", b.room || "") || order(a.uuid, b.uuid));
}
/** A stored record has a status of its own ("scheduled"), so it is wrapped; a refusal goes out as it is. */
const answer = (r) => (r.body && typeof r.status === "number" ? r : { status: 200, body: r });

export default plugin;
