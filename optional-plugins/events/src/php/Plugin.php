<?php
// Events (PHP). Mirrors src/nodejs/index.js; both must write identical bytes.
class EventsPlugin {
  const DAY = 86400;
  const STATUSES = ['scheduled', 'tentative', 'cancelled', 'postponed'];
  const MAX_NODES = 50;
  const KEEP_PAST_DAYS = 365;
  const FIELDS = [
    'event' => ['title', 'start', 'end', 'timeZone', 'status', 'venue', 'category', 'group', 'page', 'description'],
    'venue' => ['name', 'room', 'address', 'mapUrl'],
  ];
  private static function text($v) { return is_string($v) || is_int($v) || is_float($v) ? trim((string) $v) : ''; }
  private static function bad($status, $error) { return ['status' => $status, 'body' => ['error' => $error]]; }

  // ---- times: said in a zone ("2027-01-15 18:00"), kept as UTC ISO date-times; an all-day event keeps plain dates ----
  // named zones only: PHP also knows offsets and abbreviations, which name no place's clock changes
  private static function zone($name) {
    if (!preg_match('/^(UTC|[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+)$/D', $name)) { return null; }
    try { return new \DateTimeZone($name); } catch (\Throwable $e) { return null; }
  }
  private static function isDate($s) {
    return is_string($s) && preg_match('/^(\d{4})-(\d{2})-(\d{2})$/D', $s, $m) && checkdate((int) $m[2], (int) $m[3], (int) $m[1]);
  }
  private static function iso($seconds) { return gmdate('Y-m-d\TH:i:s', $seconds) . '.000Z'; }
  private static function seconds($iso) { return (new \DateTimeImmutable($iso, new \DateTimeZone('UTC')))->getTimestamp(); }
  /** What was written for a time: null for nothing, false for something that is no time, a date, or a UTC date-time. */
  private static function when($value, $zone) {
    $s = self::text($value);
    if ($s === '') { return null; }
    if (self::isDate($s)) { return $s; }
    if (!preg_match('/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})?$/D', $s, $m)) { return false; }
    $sec = ($m[4] ?? '') === '' ? '00' : $m[4];
    if (!self::isDate($m[1]) || (int) $m[2] > 23 || (int) $m[3] > 59 || (int) $sec > 59) { return false; }
    $utc = self::seconds("{$m[1]}T{$m[2]}:{$m[3]}:{$sec}Z");
    $at = $utc;
    $offset = $m[5] ?? '';
    if ($offset !== '' && $offset !== 'Z') {
      $at = $utc - ($offset[0] === '-' ? -1 : 1) * ((int) substr($offset, 1, 2) * 60 + (int) substr($offset, 4)) * 60;
    } elseif ($offset === '') {
      // the zone's offset at that moment: twice, because the first guess may fall on the other side of a clock change
      $z = self::zone($zone);
      for ($i = 0; $i < 2; $i++) { $at = $utc - $z->getOffset(new \DateTimeImmutable("@$at")); }
    }
    return self::iso($at);
  }
  private static function nextDay($date) { return gmdate('Y-m-d', self::seconds("{$date}T00:00:00Z") + self::DAY); }
  private static function startsAt($e) { return self::seconds(self::isDate($e['start']) ? self::when("{$e['start']} 00:00", $e['timeZone']) : $e['start']); }
  /** When it is over: its end, the end of its last day, or its start when no end is known. */
  private static function endsAt($e) {
    $last = ($e['end'] ?? '') !== '' ? $e['end'] : $e['start'];
    return self::seconds(self::isDate($e['start']) ? self::when(self::nextDay($last) . ' 00:00', $e['timeZone']) : $last);
  }
  private static function said($t, $zone) {
    if (!$t || self::isDate($t)) { return (string) $t; }
    return (new \DateTimeImmutable($t))->setTimezone(self::zone($zone))->format('Y-m-d H:i');
  }
  private static function zoneOf($ctx) { $z = self::text($ctx->settings['timeZone'] ?? ''); return self::zone($z) ? $z : 'UTC'; }
  private static function now($ctx) { return intdiv((int) $ctx->now(), 1000); }
  private static function newId($ctx, $kind) { return $kind . '-' . base_convert((string) (int) $ctx->now(), 10, 36) . '-' . bin2hex(random_bytes(6)); }

  /** Events in time order with their venue in place of its uuid. */
  private function views($ctx) {
    $venues = [];
    foreach ($ctx->entities->list('venue') as $v) { $venues[$v['uuid']] = $v; }
    $list = array_map(function ($e) use ($venues) { return self::view($e, $venues); }, array_values($ctx->entities->list('event')));
    usort($list, function ($a, $b) { return self::startsAt($a) <=> self::startsAt($b) ?: strcmp($a['title'], $b['title']) ?: strcmp($a['uuid'], $b['uuid']); });
    return $list;
  }
  private static function view($e, $venues) {
    $v = $venues[$e['venue'] ?? ''] ?? null;
    return [
      'uuid' => $e['uuid'], 'title' => $e['title'], 'start' => $e['start'], 'end' => $e['end'] ?? '', 'allDay' => self::isDate($e['start']), 'timeZone' => $e['timeZone'], 'status' => $e['status'],
      'venue' => $v ? ['uuid' => $v['uuid'], 'name' => $v['name'], 'room' => $v['room'] ?? '', 'address' => $v['address'] ?? '', 'mapUrl' => $v['mapUrl'] ?? ''] : null,
      'category' => $e['category'] ?? '', 'group' => $e['group'] ?? '', 'page' => $e['page'] ?? '', 'description' => $e['description'] ?? '', 'sequence' => $e['sequence'] ?? 0, 'updated' => $e['updated'],
    ];
  }
  private static function joined($parts) { return implode(', ', array_filter($parts, function ($x) { return $x !== '' && $x !== null; })); }
  private static function venueName($v) { return self::joined([$v['name'], $v['room'] ?? '']); }

  // ---- iCalendar (RFC 5545) ----
  private static function icsText($s) {
    return preg_replace('/\r\n|\r|\n/', '\\n', strtr((string) $s, ['\\' => '\\\\', ';' => '\\;', ',' => '\\,']));
  }
  /** A line is at most 75 bytes; a longer one goes on after a space, never cut inside a character. */
  private static function fold($line) {
    $out = '';
    $bytes = 0;
    foreach (mb_str_split($line, 1, 'UTF-8') as $ch) {
      $n = strlen($ch);
      if ($bytes + $n > 75) { $out .= "\r\n "; $bytes = 1; }
      $out .= $ch;
      $bytes += $n;
    }
    return $out;
  }
  private static function icsTime($iso) { return str_replace(['-', ':'], '', preg_replace('/\.\d+Z$/', 'Z', $iso)); }
  private static function calendar($events, $name, $host, $links) {
    $lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//HAXcms//Events//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:' . self::icsText($name), 'REFRESH-INTERVAL;VALUE=DURATION:PT6H', 'X-PUBLISHED-TTL:PT6H'];
    foreach ($events as $e) {
      array_push($lines, 'BEGIN:VEVENT', 'UID:' . self::icsText($e['uuid']) . "@$host", 'DTSTAMP:' . self::icsTime($e['updated']), "SEQUENCE:{$e['sequence']}");
      if ($e['allDay']) {
        array_push($lines, 'DTSTART;VALUE=DATE:' . str_replace('-', '', $e['start']), 'DTEND;VALUE=DATE:' . str_replace('-', '', self::nextDay($e['end'] !== '' ? $e['end'] : $e['start'])));
      } else {
        $lines[] = 'DTSTART:' . self::icsTime($e['start']);
        if ($e['end'] !== '') { $lines[] = 'DTEND:' . self::icsTime($e['end']); }
      }
      $lines[] = 'SUMMARY:' . self::icsText($e['status'] === 'postponed' ? "Postponed: {$e['title']}" : $e['title']);
      // iCalendar has no "postponed": tentative is its nearest
      $lines[] = 'STATUS:' . (['scheduled' => 'CONFIRMED', 'cancelled' => 'CANCELLED'][$e['status']] ?? 'TENTATIVE');
      if ($e['venue']) { $lines[] = 'LOCATION:' . self::icsText(self::joined([$e['venue']['name'], $e['venue']['room'], $e['venue']['address']])); }
      if ($e['description'] !== '') { $lines[] = 'DESCRIPTION:' . self::icsText($e['description']); }
      if ($e['category'] !== '') { $lines[] = 'CATEGORIES:' . self::icsText($e['category']); }
      if (isset($links[$e['page']])) { $lines[] = "URL:{$links[$e['page']]}"; }
      $lines[] = 'END:VEVENT';
    }
    array_push($lines, 'END:VCALENDAR', '');
    return implode("\r\n", array_map([self::class, 'fold'], $lines));
  }

  /** A name as part of a file name, with a short hash when it lost something on the way or another name has the plain one. */
  private static function slug($name, $hashed = false) {
    $low = strtr($name, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz');
    $s = preg_replace('/-$/D', '', substr(preg_replace('/^-|-$/D', '', preg_replace('/[^a-z0-9]+/', '-', $low)), 0, 40));
    if (!$hashed && $s === str_replace(' ', '-', $low)) { return $s; }
    return ($s !== '' ? "$s-" : '') . hash('fnv1a32', $name);
  }

  /** Pages a visitor can open, as id => address. A link to any other would give away a page that is not published. */
  private function pageLinks($ctx) {
    $out = [];
    foreach ($ctx->entities->list('page', ['listed' => true]) as $p) {
      $slug = ($p['slug'] ?? '') !== '' ? $p['slug'] : $p['id'];
      $out[$p['id']] = $ctx->site['url'] . ltrim((string) $slug, '/');
    }
    return $out;
  }

  private static function json($v) { return json_encode($v, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_LINE_TERMINATORS | JSON_INVALID_UTF8_SUBSTITUTE); }

  /** Write events.json and every calendar. Called after each change and on a rebuild, so they never lag behind. */
  private function writeFiles($ctx) {
    $since = self::now($ctx) - self::KEEP_PAST_DAYS * self::DAY;
    $events = array_values(array_filter($this->views($ctx), function ($e) use ($since) { return self::endsAt($e) >= $since; }));
    $site = $ctx->entities->get('site') ?: [];
    $title = self::text($site['title'] ?? '') ?: 'Events';
    $links = $this->pageLinks($ctx);
    $host = (string) $ctx->site['id'];
    $feeds = [];
    $before = $ctx->storage->read('feeds');
    $before = is_array($before) ? $before : [];
    foreach (['group', 'category'] as $kind) {
      $names = array_values(array_unique(array_filter(array_column($events, $kind), function ($x) { return $x !== ''; })));
      sort($names, SORT_STRING);
      foreach ($names as $name) {
        // an address people subscribed to never changes, and never becomes another group's
        $had = null;
        foreach ($before as $f) { if ($f['kind'] === $kind && $f['name'] === $name) { $had = $f; break; } }
        $plain = "events-$kind-" . self::slug($name) . '.ics';
        $taken = in_array($plain, array_column(array_merge($before, $feeds), 'file'), true);
        $feeds[] = $had ?: ['kind' => $kind, 'name' => $name, 'file' => $taken ? "events-$kind-" . self::slug($name, true) . '.ics' : $plain];
      }
    }
    $files = array_column($feeds, 'file');
    $all = $feeds;
    foreach ($before as $f) { if (!in_array($f['file'], $files, true)) { $all[] = $f; } }
    if (self::json($all) !== self::json($before)) { $ctx->storage->write('feeds', $all); }
    $ctx->files->writeManaged('events.ics', self::calendar($events, $title, $host, $links));
    foreach ($all as $f) {
      $some = array_filter($events, function ($e) use ($f) { return $e[$f['kind']] === $f['name']; });
      $ctx->files->writeManaged($f['file'], self::calendar($some, "$title: {$f['name']}", $host, $links));
    }
    $base = strlen($ctx->site['url']);
    $ctx->files->writeManaged('events.json', self::json([
      'timeZone' => self::zoneOf($ctx),
      'feeds' => array_merge([['kind' => 'all', 'name' => '', 'file' => 'events.ics']], $feeds),
      'events' => array_map(function ($e) use ($links, $base) { return $e + ['link' => isset($links[$e['page']]) ? substr($links[$e['page']], $base) : '']; }, $events),
    ]));
  }

  /** One event or venue as it will be kept, or a message saying what is wrong. The rules every writer is held to. */
  private function checked($ctx, $kind, $r, $previous) {
    $limit = function ($k, $max) use ($r) { return mb_substr(self::text($r[$k] ?? ''), 0, $max, 'UTF-8'); };
    if ($kind === 'venue') {
      $v = ['uuid' => (string) $r['uuid'], 'name' => $limit('name', 200), 'room' => $limit('room', 100), 'address' => $limit('address', 300), 'mapUrl' => $limit('mapUrl', 1000)];
      if ($v['name'] === '') { return ['message' => 'Give the venue a name']; }
      if ($v['mapUrl'] !== '' && !preg_match('/^https?:\/\/[^\s"\'<>]+$/iD', $v['mapUrl'])) { return ['message' => 'A map link starts with http:// or https://']; }
      $same = function ($x) { return mb_strtolower($x['name'] . '|' . ($x['room'] ?? ''), 'UTF-8'); };
      foreach ($ctx->entities->list('venue') as $x) {
        if ($x['uuid'] !== $v['uuid'] && $same($x) === $same($v)) { return ['message' => 'That venue is already there', 'status' => 409]; }
      }
      return ['record' => $v];
    }
    $zone = self::text($r['timeZone'] ?? '') ?: self::zoneOf($ctx);
    if (!self::zone($zone)) { return ['message' => '"' . mb_substr($zone, 0, 60, 'UTF-8') . '" is not a time zone; use one like America/New_York']; }
    $start = self::when($r['start'] ?? '', $zone);
    $end = self::when($r['end'] ?? '', $zone);
    if (self::text($r['title'] ?? '') === '') { return ['message' => 'Give the event a title']; }
    if (!$start) { return ['message' => 'Write the start like 2027-01-15 18:00, or 2027-01-15 for an all-day event']; }
    if ($end === false) { return ['message' => 'Write the end like 2027-01-15 20:00, or leave it empty']; }
    if ($end && self::isDate($end) !== self::isDate($start)) { return ['message' => 'Write the start and the end the same way, both with a time or both without']; }
    if ($end && strcmp($end, $start) < 0) { return ['message' => 'The end is before the start']; }
    $status = self::text($r['status'] ?? '') ?: 'scheduled';
    if (!in_array($status, self::STATUSES, true)) { return ['message' => 'A status is one of ' . implode(', ', self::STATUSES)]; }
    $venue = self::text($r['venue'] ?? '');
    if ($venue !== '' && !$ctx->entities->get('venue', $venue)) { return ['message' => "That venue is not one of this site's"]; }
    $page = self::text($r['page'] ?? '');
    // a page deleted since is no reason to refuse another change
    if ($page !== '' && $page !== ($previous['page'] ?? '') && !$ctx->entities->get('page', $page)) { return ['message' => "That page is not one of this site's"]; }
    return ['record' => [
      'uuid' => (string) $r['uuid'], 'title' => $limit('title', 200), 'start' => $start, 'end' => $end ?: '', 'timeZone' => $zone, 'status' => $status, 'venue' => $venue, 'category' => $limit('category', 100), 'group' => $limit('group', 100), 'page' => $page,
      'description' => $limit('description', 5000), 'sequence' => $previous ? (int) ($previous['sequence'] ?? 0) + 1 : 0, 'updated' => self::iso(self::now($ctx)),
    ]];
  }
  private function guard($ctx) {
    $c = $this->checked($ctx, $ctx->entityType, $ctx->subject, $ctx->previous ?? null);
    return $c['record'] ?? $ctx->veto($c['message'], $c['status'] ?? 422);
  }
  private static function save($ctx, $kind, $record) {
    $r = $ctx->entities->save($kind, $record);
    return !empty($r['veto']) ? self::bad($r['veto']['status'] ?? 422, $r['veto']['message']) : $r['record'];
  }
  private static function picked($kind, $body) {
    $out = [];
    foreach (self::FIELDS[$kind] as $k) { if (isset($body[$k])) { $out[$k] = self::text($body[$k]); } }
    return $out;
  }
  private function create($ctx, $kind, $body) {
    // start and title are asked for in the hook's words, so an empty one is passed on
    $base = $kind === 'event' ? ['title' => '', 'start' => ''] : ['name' => ''];
    return self::save($ctx, $kind, array_merge(['uuid' => self::newId($ctx, $kind)], $base, self::picked($kind, $body)));
  }
  private function update($ctx, $kind, $id, $body) {
    $now = $ctx->entities->get($kind, (string) $id);
    if (!$now) { return self::bad(404, "No such $kind"); }
    return self::save($ctx, $kind, array_merge($now, self::picked($kind, $body)));
  }
  private function remove($ctx, $kind, $id) {
    if (!$ctx->entities->get($kind, (string) $id)) { return self::bad(404, "No such $kind"); }
    $r = $ctx->entities->delete($kind, (string) $id);
    return is_array($r) && !empty($r['veto']) ? self::bad($r['veto']['status'] ?? 409, $r['veto']['message']) : ['deleted' => true];
  }
  /** "event:<uuid>" and "venue:<uuid>": how the screen names its rows. */
  private static function rowOf($v) { return preg_match('/^(event|venue):(.+)$/D', self::text($v), $m) ? ['kind' => $m[1], 'id' => $m[2]] : null; }
  private static function idsOf($req) {
    $ids = $req['body']['ids'] ?? [];
    return array_values(array_filter(array_map([self::class, 'rowOf'], is_array($ids) ? $ids : [])));
  }
  /** A stored record has a status of its own ("scheduled"), so it is wrapped; a refusal goes out as it is. */
  private static function answer($r) { return isset($r['body']) && is_int($r['status'] ?? null) ? $r : ['status' => 200, 'body' => $r]; }
  private function venuesByName($ctx) {
    $list = array_values($ctx->entities->list('venue'));
    usort($list, function ($a, $b) { return strcmp(mb_strtolower($a['name'], 'UTF-8'), mb_strtolower($b['name'], 'UTF-8')) ?: strcmp($a['room'] ?? '', $b['room'] ?? '') ?: strcmp($a['uuid'], $b['uuid']); });
    return $list;
  }
  private static function whole($v, $default) { return is_numeric($v) && (int) $v !== 0 ? (int) $v : $default; }

  /**
   * Implements hook config.before.save.
   *
   * Refuses a time zone that is not a known one.
   *
   * @param object $ctx  subject: the settings being saved (values).
   * @return array  the settings, or a veto.
   */
  public function configBeforeSave($ctx) {
    $z = self::text($ctx->subject['values']['timeZone'] ?? '');
    return $z !== '' && !self::zone($z) ? $ctx->veto("\"$z\" is not a time zone; use one like America/New_York", 422) : $ctx->subject;
  }

  /**
   * Implements hook config.after.save.
   *
   * Writes the files again, which name the site's time zone.
   *
   * @param object $ctx
   * @return void
   */
  public function configAfterSave($ctx) { if ($ctx->site) { $this->writeFiles($ctx); } }

  /**
   * Implements hook entity.before.create.
   *
   * Holds a new event or venue to the rules, whoever writes it: a title and a real time, an end that is not before the
   * start, a known zone, status, venue and page; a venue's name only once.
   *
   * @param object $ctx  subject: the record; entityType: event or venue.
   * @return array  the record as it is kept, or a veto.
   */
  public function entityBeforeCreate($ctx) { return $this->guard($ctx); }

  /**
   * Implements hook entity.before.update.
   *
   * The same rules for a change; an event's sequence goes up, so subscribed calendars take the newer version.
   *
   * @param object $ctx  subject: the record as changed; previous: as stored.
   * @return array  the record as it is kept, or a veto.
   */
  public function entityBeforeUpdate($ctx) { return $this->guard($ctx); }

  /**
   * Implements hook entity.before.delete.
   *
   * Keeps a venue that events still name.
   *
   * @param object $ctx  subject: the venue.
   * @return array  the venue, or a veto.
   */
  public function entityBeforeDelete($ctx) {
    $n = count(array_filter($ctx->entities->list('event'), function ($e) use ($ctx) { return ($e['venue'] ?? '') === $ctx->subject['uuid']; }));
    return $n ? $ctx->veto("$n " . ($n === 1 ? 'event uses' : 'events use') . ' this venue', 409) : $ctx->subject;
  }

  /**
   * Implements hook entity.after.create.
   *
   * Writes the files again after an event or a venue was added.
   *
   * @param object $ctx
   * @return void
   */
  public function entityAfterCreate($ctx) { $this->writeFiles($ctx); }

  /**
   * Implements hook entity.after.update.
   *
   * Writes the files again after an event or a venue changed.
   *
   * @param object $ctx
   * @return void
   */
  public function entityAfterUpdate($ctx) { $this->writeFiles($ctx); }

  /**
   * Implements hook entity.after.delete.
   *
   * Writes the files again after an event or a venue was deleted.
   *
   * @param object $ctx
   * @return void
   */
  public function entityAfterDelete($ctx) { $this->writeFiles($ctx); }

  /**
   * Implements hook rebuild.after.
   *
   * Writes events.json and the calendars with everything else the site generates, static publishes included.
   *
   * @param object $ctx
   * @return void
   */
  public function rebuildAfter($ctx) { if ($ctx->site) { $this->writeFiles($ctx); } }

  /**
   * Implements hook describe.before.
   *
   * Adds a schema.org Event for each coming event the page is about or shows in an event-schedule block. Tentative
   * events are left out: they are not announced as happening.
   *
   * @param object $ctx  subject: { page: { id, slug } or null, graph }.
   * @return array|null  the subject with the events added.
   */
  public function describeBefore($ctx) {
    $s = $ctx->subject;
    if (empty($s['page'])) { return null; }
    $page = $ctx->entities->get('page', $s['page']['id']);
    $blocks = [];
    preg_match_all('/<event-schedule\b((?:[^>"\']|"[^"]*"|\'[^\']*\')*)>/i', (string) ($page['content'] ?? ''), $found);
    foreach ($found[1] as $attributes) {
      $attr = function ($name) use ($attributes) {
        if (!preg_match('/\s' . $name . '\s*=\s*(?:"([^"]*)"|\'([^\']*)\')/i', $attributes, $a)) { return ''; }
        return trim(str_replace(['&quot;', '&#39;', '&#039;', '&lt;', '&gt;', '&amp;'], ['"', "'", "'", '<', '>', '&'], $a[2] ?? $a[1]));
      };
      $blocks[] = ['group' => $attr('group'), 'category' => $attr('category'), 'event' => $attr('event')];
    }
    $now = self::now($ctx);
    $shown = function ($e) use ($s, $blocks) {
      if ($e['page'] === $s['page']['id']) { return true; }
      foreach ($blocks as $b) {
        if ($b['event'] !== '' ? $b['event'] === $e['uuid'] : ($b['group'] === '' || $b['group'] === $e['group']) && ($b['category'] === '' || $b['category'] === $e['category'])) { return true; }
      }
      return false;
    };
    $events = array_slice(array_values(array_filter($this->views($ctx), function ($e) use ($now, $shown) { return $e['status'] !== 'tentative' && self::endsAt($e) >= $now && $shown($e); })), 0, self::MAX_NODES);
    if (!$events) { return null; }
    $links = $this->pageLinks($ctx);
    $status = ['scheduled' => 'EventScheduled', 'cancelled' => 'EventCancelled', 'postponed' => 'EventPostponed'];
    foreach ($events as $e) {
      $node = ['@type' => 'Event', '@id' => "{$ctx->site['url']}#event-{$e['uuid']}", 'name' => $e['title'], 'startDate' => $e['start'], 'eventStatus' => "https://schema.org/{$status[$e['status']]}"];
      if ($e['end'] !== '') { $node['endDate'] = $e['end']; }
      if ($e['description'] !== '') { $node['description'] = $e['description']; }
      if ($e['venue']) { $node['location'] = ['@type' => 'Place', 'name' => self::venueName($e['venue']), 'address' => $e['venue']['address'] !== '' ? $e['venue']['address'] : $e['venue']['name']]; }
      if (isset($links[$e['page']])) { $node['url'] = $links[$e['page']]; }
      $s['graph'][] = $node;
    }
    return $s;
  }

  /**
   * Implements operation eventsList.
   *
   * Events in time order with their venues: from now on, or between from and to; one group or category when asked.
   *
   * @param object $ctx
   * @param array $req  query { from, to, group, category, limit }.
   * @return array  { timeZone, total, events }.
   */
  public function eventsList($ctx, $req) {
    $q = $req['query'] ?? [];
    $zone = self::zoneOf($ctx);
    $from = self::when($q['from'] ?? '', $zone);
    $to = self::when($q['to'] ?? '', $zone);
    if ($from === false || $to === false) { return self::bad(422, 'Write from and to like 2027-01-15 or 2027-01-15 18:00'); }
    $at = function ($t) use ($zone) { return self::seconds(self::isDate($t) ? self::when("$t 00:00", $zone) : $t); };
    $after = $from ? $at($from) : self::now($ctx);
    $group = self::text($q['group'] ?? '');
    $category = self::text($q['category'] ?? '');
    $found = array_values(array_filter($this->views($ctx), function ($e) use ($after, $to, $at, $group, $category) {
      return self::endsAt($e) >= $after && (!$to || self::startsAt($e) < $at($to)) && ($group === '' || $e['group'] === $group) && ($category === '' || $e['category'] === $category);
    }));
    $limit = min(500, max(1, self::whole($q['limit'] ?? null, 50)));
    return ['timeZone' => $zone, 'total' => count($found), 'events' => array_slice($found, 0, $limit)];
  }

  /**
   * Implements operation eventsGet.
   *
   * One event with its venue.
   *
   * @param object $ctx
   * @param array $req  params.id.
   * @return array  the event, or a 404 response.
   */
  public function eventsGet($ctx, $req) {
    foreach ($this->views($ctx) as $e) { if ($e['uuid'] === $req['params']['id']) { return ['status' => 200, 'body' => $e]; } }
    return self::bad(404, 'No such event');
  }

  /**
   * Implements operation eventsCreate.
   *
   * Adds an event.
   *
   * @param object $ctx
   * @param array $req  body: the event's fields.
   * @return array  the stored event, or a 422 response.
   */
  public function eventsCreate($ctx, $req) { return self::answer($this->create($ctx, 'event', $req['body'] ?? [])); }

  /**
   * Implements operation eventsUpdate.
   *
   * Changes an event; fields left out stay as they are.
   *
   * @param object $ctx
   * @param array $req  params.id, body.
   * @return array  the stored event, or a 404/422 response.
   */
  public function eventsUpdate($ctx, $req) { return self::answer($this->update($ctx, 'event', $req['params']['id'], $req['body'] ?? [])); }

  /**
   * Implements operation eventsCancel.
   *
   * Marks an event cancelled. It stays in the calendars, so people who subscribed see that it is off.
   *
   * @param object $ctx
   * @param array $req  params.id.
   * @return array  the stored event, or a 404 response.
   */
  public function eventsCancel($ctx, $req) { return self::answer($this->update($ctx, 'event', $req['params']['id'], ['status' => 'cancelled'])); }

  /**
   * Implements operation eventsDelete.
   *
   * Deletes an event.
   *
   * @param object $ctx
   * @param array $req  params.id.
   * @return array  { deleted: true }, or a 404 response.
   */
  public function eventsDelete($ctx, $req) { return $this->remove($ctx, 'event', $req['params']['id']); }

  /**
   * Implements operation eventsVenues.
   *
   * The site's venues by name.
   *
   * @param object $ctx
   * @param array $req
   * @return array  { venues }.
   */
  public function eventsVenues($ctx, $req) { return ['venues' => $this->venuesByName($ctx)]; }

  /**
   * Implements operation eventsVenueCreate.
   *
   * Adds a venue.
   *
   * @param object $ctx
   * @param array $req  body { name, room, address, mapUrl }.
   * @return array  the stored venue, or a 409/422 response.
   */
  public function eventsVenueCreate($ctx, $req) { return self::answer($this->create($ctx, 'venue', $req['body'] ?? [])); }

  /**
   * Implements operation eventsVenueUpdate.
   *
   * Changes a venue, and with it every event held there.
   *
   * @param object $ctx
   * @param array $req  params.id, body.
   * @return array  the stored venue, or a 404/409/422 response.
   */
  public function eventsVenueUpdate($ctx, $req) { return self::answer($this->update($ctx, 'venue', $req['params']['id'], $req['body'] ?? [])); }

  /**
   * Implements operation eventsVenueDelete.
   *
   * Deletes a venue no event uses.
   *
   * @param object $ctx
   * @param array $req  params.id.
   * @return array  { deleted: true }, or a 404/409 response.
   */
  public function eventsVenueDelete($ctx, $req) { return $this->remove($ctx, 'venue', $req['params']['id']); }

  /**
   * Implements operation eventsScreen.
   *
   * The screen Configure opens: a form for one event or venue, and the events and venues the site has.
   *
   * @param object $ctx
   * @param array $req  query { edit, page, pageSize }: edit is "venue", "event:<uuid>" or "venue:<uuid>".
   * @return array  a screen document (schema/admin-screen.schema.json).
   */
  public function eventsScreen($ctx, $req) {
    $q = $req['query'] ?? [];
    $zone = self::zoneOf($ctx);
    $venues = $this->venuesByName($ctx);
    $events = $this->views($ctx);
    $now = self::now($ctx);
    $over = function ($e) use ($now) { return self::endsAt($e) < $now; };
    // what is coming first, then what is over, latest first
    $listed = array_merge(array_values(array_filter($events, function ($e) use ($over) { return !$over($e); })), array_reverse(array_values(array_filter($events, $over))));
    $row = self::rowOf($q['edit'] ?? '');
    $record = null;
    foreach ($row ? ($row['kind'] === 'event' ? $events : $venues) : [] as $x) { if ($x['uuid'] === $row['id']) { $record = $x; } }
    $kind = $record ? $row['kind'] : (self::text($q['edit'] ?? '') === 'venue' ? 'venue' : 'event');
    $edit = $record ? "$kind:{$record['uuid']}" : ($kind === 'venue' ? 'venue' : '');
    $options = ['' => 'A new event', 'venue' => 'A new venue'];
    foreach ($listed as $e) { $options["event:{$e['uuid']}"] = "{$e['title']}, " . self::said($e['start'], $e['timeZone']); }
    foreach ($venues as $v) { $options["venue:{$v['uuid']}"] = 'Venue: ' . self::venueName($v); }
    $choose = ['property' => 'edit', 'title' => 'Working on', 'description' => 'Choose, then apply, to open another one', 'inputMethod' => 'select', 'options' => $options];
    $field = function ($property, $title, $description = '', $options = null) {
      return ['property' => $property, 'title' => $title] + ($description !== '' ? ['description' => $description] : []) + ['inputMethod' => $options ? 'select' : 'textfield'] + ($options ? ['options' => $options] : []);
    };
    if ($kind === 'venue') {
      $v = $record ?: [];
      $fields = [$choose, $field('name', 'Name'), $field('room', 'Room, field or sheet'), $field('address', 'Address'), $field('mapUrl', 'Map link')];
      $values = ['edit' => $edit, 'name' => $v['name'] ?? '', 'room' => $v['room'] ?? '', 'address' => $v['address'] ?? '', 'mapUrl' => $v['mapUrl'] ?? ''];
    } else {
      $e = $record ?: ['status' => 'scheduled', 'timeZone' => $zone];
      $places = ['' => 'None'];
      foreach ($venues as $v) { $places[$v['uuid']] = self::venueName($v); }
      $pages = ['' => 'None'];
      foreach ($ctx->entities->list('page') as $p) { $pages[$p['id']] = ($p['title'] ?? '') !== '' ? $p['title'] : $p['id']; }
      $fields = [
        $choose, $field('title', 'Title'),
        $field('start', 'Start', 'Such as 2027-01-15 18:00, or 2027-01-15 for all day'),
        $field('end', 'End', 'The same way; empty when not known'),
        $field('timeZone', 'Time zone', 'Such as America/New_York'),
        $field('venue', 'Venue', '', $places),
        $field('status', 'Status', '', ['scheduled' => 'Scheduled', 'tentative' => 'Tentative', 'cancelled' => 'Cancelled', 'postponed' => 'Postponed']),
        $field('group', 'Group', 'A team, section or track; each gets its own calendar'),
        $field('category', 'Category', 'Such as Practice or Workshop'),
        $field('page', 'Page about it', '', $pages),
        $field('description', 'Description'),
      ];
      $values = ['edit' => $edit, 'title' => $e['title'] ?? '', 'start' => self::said($e['start'] ?? '', $e['timeZone']), 'end' => self::said($e['end'] ?? '', $e['timeZone']), 'timeZone' => $e['timeZone'], 'venue' => $e['venue']['uuid'] ?? '', 'status' => $e['status'], 'group' => $e['group'] ?? '', 'category' => $e['category'] ?? '', 'page' => $e['page'] ?? '', 'description' => $e['description'] ?? ''];
    }
    $pageSize = min(100, max(1, self::whole($q['pageSize'] ?? null, 25)));
    $page = min(max(1, (int) ceil(count($listed) / $pageSize)), max(1, self::whole($q['page'] ?? null, 1)));
    $uses = function ($v) use ($events) { return count(array_filter($events, function ($e) use ($v) { return $e['venue'] && $e['venue']['uuid'] === $v['uuid']; })); };
    $rowAction = ['label' => 'Edit', 'icon' => 'icons:create', 'param' => 'edit'];
    return [
      'title' => 'Events',
      'description' => "New events are in $zone unless you say otherwise. People can subscribe to events.ics in their own calendar.",
      'query' => ['edit' => $edit, 'page' => $page, 'pageSize' => $pageSize],
      'blocks' => [
        ['type' => 'filters', 'fields' => $fields, 'values' => $values],
        ['type' => 'actions', 'items' => [['id' => 'save', 'label' => $record ? "Save $kind" : "Add $kind", 'icon' => 'icons:save', 'variant' => 'primary', 'operation' => 'eventsScreenSave', 'filters' => true, 'body' => ['edit' => $edit]]]],
        [
          'type' => 'table', 'caption' => 'Events', 'rowKey' => 'id', 'select' => true, 'rowAction' => $rowAction, 'empty' => 'No events yet.',
          'columns' => [['key' => 'title', 'label' => 'Event'], ['key' => 'start', 'label' => 'Starts'], ['key' => 'end', 'label' => 'Ends'], ['key' => 'zone', 'label' => 'Time zone'], ['key' => 'venue', 'label' => 'Venue'], ['key' => 'group', 'label' => 'Group'], ['key' => 'status', 'label' => 'Status']],
          'rows' => array_map(function ($e) use ($over) {
            return ['id' => "event:{$e['uuid']}", 'title' => $e['title'], 'start' => self::said($e['start'], $e['timeZone']), 'end' => self::said($e['end'], $e['timeZone']), 'zone' => $e['timeZone'], 'venue' => $e['venue'] ? self::venueName($e['venue']) : '', 'group' => $e['group'], 'status' => $over($e) ? "{$e['status']}, over" : $e['status']];
          }, array_slice($listed, ($page - 1) * $pageSize, $pageSize)),
          'paging' => ['page' => $page, 'pageSize' => $pageSize, 'total' => count($listed), 'pageSizes' => [25, 50, 100]],
        ],
        [
          'type' => 'table', 'caption' => 'Venues', 'rowKey' => 'id', 'select' => true, 'rowAction' => $rowAction, 'empty' => 'No venues yet.',
          'columns' => [['key' => 'name', 'label' => 'Venue'], ['key' => 'room', 'label' => 'Room'], ['key' => 'address', 'label' => 'Address'], ['key' => 'events', 'label' => 'Events', 'kind' => 'number']],
          'rows' => array_map(function ($v) use ($uses) { return ['id' => "venue:{$v['uuid']}", 'name' => $v['name'], 'room' => $v['room'] ?? '', 'address' => $v['address'] ?? '', 'events' => $uses($v)]; }, $venues),
        ],
        ['type' => 'actions', 'items' => [
          ['id' => 'cancel', 'label' => 'Cancel events', 'icon' => 'notification:event-busy', 'operation' => 'eventsScreenCancel', 'selection' => 'required'],
          ['id' => 'delete', 'label' => 'Delete', 'icon' => 'icons:delete', 'variant' => 'danger', 'operation' => 'eventsScreenDelete', 'selection' => 'required', 'confirm' => 'Delete what is checked? An event people may have in their calendars is better cancelled, so they see it is off.'],
        ]],
      ],
    ];
  }

  /**
   * Implements operation eventsScreenSave.
   *
   * Saves the screen's form: a new event or venue, or changes to the one that is open.
   *
   * @param object $ctx
   * @param array $req  body { edit: what the form was drawn for, filters: its values }.
   * @return array  { message }, or a 404/409/422 response.
   */
  public function eventsScreenSave($ctx, $req) {
    $b = $req['body'] ?? [];
    $f = is_array($b['filters'] ?? null) ? $b['filters'] : [];
    // choosing another one does not load it until it is applied: these values are not that one's
    if (self::text($f['edit'] ?? '') !== self::text($b['edit'] ?? '')) { return self::bad(409, 'Apply your choice under Working on first, then save'); }
    $row = self::rowOf($b['edit'] ?? '');
    $kind = $row ? $row['kind'] : (self::text($b['edit'] ?? '') === 'venue' ? 'venue' : 'event');
    $r = $row ? $this->update($ctx, $kind, $row['id'], $f) : $this->create($ctx, $kind, $f);
    if (isset($r['body'])) { return $r; }
    return ['message' => ($kind === 'event' ? 'Event' : 'Venue') . ($row ? ' saved' : ' added')];
  }

  /**
   * Implements operation eventsScreenCancel.
   *
   * Marks the events checked on the screen as cancelled.
   *
   * @param object $ctx
   * @param array $req  body.ids: row ids.
   * @return array  { message }.
   */
  public function eventsScreenCancel($ctx, $req) {
    $n = 0;
    foreach (self::idsOf($req) as $row) {
      if ($row['kind'] === 'event' && !isset($this->update($ctx, 'event', $row['id'], ['status' => 'cancelled'])['body'])) { $n++; }
    }
    return ['message' => "Cancelled $n " . ($n === 1 ? 'event' : 'events')];
  }

  /**
   * Implements operation eventsScreenDelete.
   *
   * Deletes the events and venues checked on the screen; a venue that events still use stays.
   *
   * @param object $ctx
   * @param array $req  body.ids: row ids.
   * @return array  { message }.
   */
  public function eventsScreenDelete($ctx, $req) {
    $n = 0;
    $kept = 0;
    $rows = self::idsOf($req);
    // events first, so a venue checked with its last event can go
    usort($rows, function ($a, $b) { return strcmp($a['kind'], $b['kind']); });
    foreach ($rows as $row) {
      $r = $this->remove($ctx, $row['kind'], $row['id']);
      if (!empty($r['deleted'])) { $n++; } elseif (($r['status'] ?? null) === 409) { $kept++; }
    }
    return ['message' => "Deleted $n" . ($kept ? ". Kept $kept " . ($kept === 1 ? 'venue' : 'venues') . ' that events use' : '')];
  }
}
