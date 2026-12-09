<?php
// Publish scheduler (PHP). Mirrors src/nodejs/index.js.
class PublishSchedulerPlugin {
  const NS = 'publish-scheduler';
  private static function mine($p) { return $p['metadata']['plugins'][self::NS] ?? []; }
  private static function parse($v) {
    try { return new \DateTimeImmutable((string) $v, new \DateTimeZone('UTC')); } catch (\Throwable $e) { return null; }
  }
  private static function valid($v) { return $v === null || self::parse($v) !== null; }
  /** As Date#toISOString() writes it: UTC with milliseconds. */
  private static function iso($v) { return self::parse($v)->setTimezone(new \DateTimeZone('UTC'))->format('Y-m-d\TH:i:s.v\Z'); }
  private static function ms($v) { $d = self::parse($v); return $d ? $d->getTimestamp() * 1000 + (int) $d->format('v') : null; }

  /**
   * Implements operation publishSchedulerSet.
   *
   * Sets or clears a page's publishAt and unpublishAt times, stored in metadata.plugins.publish-scheduler.
   *
   * @param object $ctx
   * @param array $req  params.pageId and body { publishAt, unpublishAt }.
   * @return array  { pageId, publishAt, unpublishAt }, or a 404/409/422 response.
   */
  public function publishSchedulerSet($ctx, $req) {
    $page = $ctx->entities->get('page', $req['params']['pageId'] ?? null);
    if (!$page) { return ['status' => 404, 'body' => ['error' => 'no such page']]; }
    $b = $req['body'] ?? [];
    if (!self::valid($b['publishAt'] ?? null) || !self::valid($b['unpublishAt'] ?? null)) { return ['status' => 422, 'body' => ['error' => 'publishAt and unpublishAt are ISO date-times']]; }
    $next = self::mine($page);
    foreach (['publishAt', 'unpublishAt'] as $k) {
      if (!array_key_exists($k, $b)) { continue; }
      if ($b[$k]) { $next[$k] = self::iso($b[$k]); } else { unset($next[$k]); }
    }
    $page['metadata'] = $page['metadata'] ?? [];
    $page['metadata']['plugins'] = $page['metadata']['plugins'] ?? [];
    $page['metadata']['plugins'][self::NS] = (object) $next;
    $r = $ctx->entities->save('page', $page);
    if (!empty($r['veto'])) { return ['status' => 409, 'body' => ['error' => $r['veto']['message']]]; }
    return array_merge(['pageId' => $page['id']], $next);
  }

  /**
   * Implements operation publishSchedulerDue.
   *
   * Lists the pages that have a publish or unpublish time set.
   *
   * @param object $ctx
   * @return array  { pageId, title, publishAt, unpublishAt } per page.
   */
  public function publishSchedulerDue($ctx) {
    $out = [];
    foreach ($ctx->entities->list('page') as $p) {
      $m = self::mine($p);
      if (!empty($m['publishAt']) || !empty($m['unpublishAt'])) { $out[] = array_merge(['pageId' => $p['id'], 'title' => $p['title'] ?? null], $m); }
    }
    return $out;
  }

  /**
   * Implements schedule publish.
   *
   * Publishes and unpublishes the pages whose times have passed, every 15 minutes. Core runs it inside one bulk
   * transaction, so git commits once for the whole batch.
   *
   * @param object $ctx
   * @return array  { published, unpublished } counts.
   */
  public function publishDue($ctx) {
    $now = $ctx->now();
    $published = 0; $unpublished = 0;
    foreach ($ctx->entities->list('page') as $page) {
      $s = self::mine($page);
      $change = null;
      if (!empty($s['publishAt']) && self::ms($s['publishAt']) <= $now) { $change = true; unset($s['publishAt']); $published++; }
      if (!empty($s['unpublishAt']) && self::ms($s['unpublishAt']) <= $now) { $change = false; unset($s['unpublishAt']); $unpublished++; }
      if ($change === null) { continue; }
      $page['metadata'] = $page['metadata'] ?? [];
      $page['metadata']['published'] = $change;
      $page['metadata']['plugins'] = $page['metadata']['plugins'] ?? [];
      $page['metadata']['plugins'][self::NS] = (object) $s;
      $ctx->entities->save('page', $page);
    }
    if ($published || $unpublished) { $ctx->log->info("published $published, unpublished $unpublished"); }
    return ['published' => $published, 'unpublished' => $unpublished];
  }
}
