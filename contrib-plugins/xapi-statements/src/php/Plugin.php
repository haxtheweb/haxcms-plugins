<?php
// xAPI statements (PHP). Mirrors src/nodejs/index.js. Statements queue per site and go to the LRS in batches.
class XapiStatementsPlugin {
  const VERBS = ['completed' => 'http://adlnet.gov/expapi/verbs/completed', 'answered' => 'http://adlnet.gov/expapi/verbs/answered', 'experienced' => 'http://adlnet.gov/expapi/verbs/experienced'];
  /** Milliseconds since the epoch as Date#toISOString() writes them. */
  private static function iso($ms) { return gmdate('Y-m-d\TH:i:s', intdiv((int) $ms, 1000)) . sprintf('.%03dZ', ((int) $ms) % 1000); }
  private static function host($ctx) { return strtolower((string) parse_url((string) ($ctx->settings['endpoint'] ?? ''), PHP_URL_HOST)); }

  /**
   * Implements operation xapiStatementsRecord.
   *
   * Queues a completed, answered or experienced statement for the signed-in user; the flush schedule sends the queue
   * to the LRS.
   *
   * @param object $ctx
   * @param array $req  body { verb, object, result }.
   * @return array  { queued: id }, or a 422 response.
   */
  public function xapiStatementsRecord($ctx, $req) {
    $b = $req['body'] ?? [];
    if (!isset(self::VERBS[$b['verb'] ?? ''])) { return ['status' => 422, 'body' => ['error' => 'verb must be one of ' . implode(', ', array_keys(self::VERBS))]]; }
    $queue = $ctx->storage->read('queue') ?: [];
    $st = ['id' => 'st-' . (count($queue) + 1) . '-' . $ctx->now(), 'userId' => $ctx->user['id'], 'verb' => $b['verb'], 'object' => (string) ($b['object'] ?? ''), 'result' => $b['result'] ?? null, 'at' => self::iso($ctx->now())];
    $queue[] = $st;
    $ctx->storage->write('queue', $queue);
    return ['queued' => $st['id']];
  }

  /**
   * Implements schedule flush.
   *
   * Sends the whole queue to the LRS in one POST every five minutes, and empties it only when the LRS accepts it. It
   * remembers which statement ids went out for each user, for privacy export and delete.
   *
   * @param object $ctx
   * @return array  { sent } count; throws when the LRS refuses, so the run is reported as failed.
   */
  public function flush($ctx) {
    $queue = $ctx->storage->read('queue') ?: [];
    if (!$queue) { return ['sent' => 0]; }
    $body = array_map(function ($s) use ($ctx) {
      // a key the queued statement does not have stays out, as JSON.stringify leaves out undefined in Node
      $account = [];
      if (isset($ctx->site['url'])) { $account['homePage'] = $ctx->site['url']; }
      if (array_key_exists('userId', $s)) { $account['name'] = $s['userId']; }
      $verb = isset(self::VERBS[$s['verb'] ?? '']) ? ['id' => self::VERBS[$s['verb']]] : (object) [];
      $st = ['id' => $s['id'] ?? null, 'actor' => ['account' => (object) $account], 'verb' => $verb, 'object' => array_key_exists('object', $s) ? ['id' => $s['object']] : (object) []];
      if (!array_key_exists('id', $s)) { unset($st['id']); }
      if (!empty($s['result'])) { $st['result'] = $s['result']; }
      if (array_key_exists('at', $s)) { $st['timestamp'] = $s['at']; }
      return $st;
    }, $queue);
    $res = $ctx->fetch($ctx->settings['endpoint'], ['method' => 'POST', 'headers' => ['content-type' => 'application/json', 'x-experience-api-version' => '1.0.3', 'authorization' => 'Basic ' . base64_encode((string) ($ctx->settings['auth'] ?? ''))], 'body' => json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)]);
    if ($res['status'] < 200 || $res['status'] > 299) { throw new \RuntimeException("LRS answered {$res['status']}"); }
    $sent = $ctx->storage->read('sent') ?: [];
    foreach ($queue as $s) { $u = (string) ($s['userId'] ?? 'undefined'); $sent[$u] = array_merge($sent[$u] ?? [], [$s['id'] ?? null]); }
    $ctx->storage->write('sent', (object) $sent);
    $ctx->storage->write('queue', []);
    return ['sent' => count($queue)];
  }

  /**
   * Implements contract privacy.export, operation export.
   *
   * Adds the ids of the user's statements that already went to the LRS, and the LRS host. Core exports the queue
   * itself (personalData store).
   *
   * @param object $ctx
   * @param array $input  { userId }.
   * @return array|null  { sentToLrs }, or null when nothing was sent.
   */
  public function privacyExportExport($ctx, $input) {
    $ids = ($ctx->storage->read('sent') ?: [])[$input['userId']] ?? [];
    return $ids ? ['sentToLrs' => ['host' => self::host($ctx), 'statementIds' => $ids]] : null;
  }

  /**
   * Implements contract privacy.delete, operation delete.
   *
   * Forgets which statements went to the LRS for the user and warns the admin to void them there. Core erases the
   * queue; the LRS keeps its copies.
   *
   * @param object $ctx
   * @param array $input  { userId }.
   * @return array  { removed } count.
   */
  public function privacyDeleteDelete($ctx, $input) {
    $sent = $ctx->storage->read('sent') ?: [];
    $ids = $sent[$input['userId']] ?? [];
    if (!$ids) { return ['removed' => 0]; }
    unset($sent[$input['userId']]);
    $ctx->storage->write('sent', (object) $sent);
    $ctx->log->warn(count($ids) . ' statements for an erased user remain in the LRS at ' . self::host($ctx) . '; void them there');
    return ['removed' => count($ids)];
  }
}
