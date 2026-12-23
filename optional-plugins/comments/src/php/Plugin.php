<?php
// Comments (PHP). Mirrors src/nodejs/index.js.
class CommentsPlugin {
  const MODERATORS = ['admin', 'editor'];
  private function esc($s) { return htmlspecialchars((string) $s, ENT_QUOTES | ENT_HTML5, 'UTF-8'); }
  private function isMod($user) { return is_array($user) && count(array_intersect($user['roles'] ?? [], self::MODERATORS)) > 0; }
  private function all($ctx) { return $ctx->storage->read('comments') ?: []; }
  private function find($list, $id) { foreach ($list as $i => $c) { if ($c['id'] === $id) { return $i; } } return null; }

  const HOUR = 3600000;
  const ROUTE = 'x/api/v1/plugins/comments/';
  const PAGE_SIZE = 20;

  private static function hostOf($url) { return preg_match('/^[a-z][a-z0-9+.-]*:\/\/([^\/?#]*)/i', (string) $url, $m) ? strtolower($m[1]) : ''; }

  /**
   * Security (origin): the site's own address, or the address this request was made to. A page on another site can
   * choose neither, and a site with no address of its own set still works.
   */
  private static function sameSite($ctx, $req) {
    $origin = (string) ($req['headers']['origin'] ?? '');
    return $origin === '' || self::hostOf($origin) === self::hostOf($ctx->site['url']) || self::hostOf($origin) === strtolower((string) ($req['headers']['host'] ?? ''));
  }

  /** Security (privacy): a visitor never gets the account a comment belongs to. */
  private static function publicView($c) {
    return ['id' => $c['id'], 'pageId' => $c['pageId'], 'authorName' => $c['authorName'], 'body' => $c['body'], 'at' => $c['at'] ?? null, 'status' => $c['status']];
  }

  /** The last number given out and this hour's count of visitors' comments. */
  private static function metaOf($ctx) {
    $m = $ctx->storage->read('meta');
    $m = is_array($m) ? $m : [];
    return ['seq' => (int) ($m['seq'] ?? 0), 'windowStart' => (int) ($m['windowStart'] ?? 0), 'count' => (int) ($m['count'] ?? 0)];
  }

  /**
   * Implements operation commentsScreen.
   *
   * The screen Configure opens: comments waiting for review, or the approved ones, to approve or delete.
   *
   * @param object $ctx
   * @param array $req  query show (pending, approved or all) and page.
   * @return array  a screen document (schema/admin-screen.schema.json), or a 403 response.
   */
  public function commentsScreen($ctx, $req) {
    if (!$this->isMod($ctx->user)) { return ['status' => 403, 'body' => ['error' => 'only editors can moderate']]; }
    $q = $req['query'] ?? [];
    $list = $this->all($ctx);
    $count = function ($status) use ($list) { return count(array_filter($list, function ($c) use ($status) { return $c['status'] === $status; })); };
    $show = in_array($q['show'] ?? null, ['pending', 'approved', 'all'], true) ? $q['show'] : 'pending';
    $found = array_reverse(array_values(array_filter($list, function ($c) use ($show) { return $show === 'all' || $c['status'] === $show; })));
    $pages = max(1, (int) ceil(count($found) / self::PAGE_SIZE));
    $page = min($pages, max(1, (int) (is_numeric($q['page'] ?? null) ? $q['page'] : 1)));
    $rows = [];
    foreach (array_slice($found, ($page - 1) * self::PAGE_SIZE, self::PAGE_SIZE) as $c) {
      $on = $ctx->entities->get('page', $c['pageId']);
      $rows[] = ['id' => $c['id'], 'name' => $c['authorName'], 'comment' => $c['body'], 'page' => is_array($on) && ($on['title'] ?? '') !== '' ? $on['title'] : $c['pageId'], 'at' => $c['at'] ?? null, 'status' => $c['status'] === 'pending' ? 'Waiting' : ($c['status'] === 'approved' ? 'Approved' : 'Rejected')];
    }
    return [
      'title' => 'Comments',
      'query' => ['show' => $show, 'page' => $page],
      'blocks' => [
        ['type' => 'stats', 'items' => [['label' => 'Waiting for review', 'value' => $count('pending')], ['label' => 'Approved', 'value' => $count('approved')]]],
        ['type' => 'filters', 'fields' => [['property' => 'show', 'title' => 'Show', 'inputMethod' => 'select', 'options' => ['pending' => 'Waiting for review', 'approved' => 'Approved', 'all' => 'All']]], 'values' => ['show' => $show]],
        ['type' => 'table', 'caption' => 'Comments', 'columns' => [['key' => 'name', 'label' => 'Name'], ['key' => 'comment', 'label' => 'Comment'], ['key' => 'page', 'label' => 'Page'], ['key' => 'at', 'label' => 'Sent', 'kind' => 'time'], ['key' => 'status', 'label' => 'Status']], 'rows' => $rows, 'rowKey' => 'id', 'select' => true, 'empty' => $show === 'pending' ? 'Nothing is waiting for review.' : 'No comments yet.', 'paging' => ['page' => $page, 'pageSize' => self::PAGE_SIZE, 'total' => count($found)]],
        ['type' => 'actions', 'items' => [
          ['id' => 'approve', 'label' => 'Approve', 'icon' => 'icons:check', 'variant' => 'primary', 'operation' => 'commentsReview', 'body' => ['do' => 'approve'], 'selection' => 'required'],
          ['id' => 'delete', 'label' => 'Delete', 'icon' => 'icons:delete', 'variant' => 'danger', 'operation' => 'commentsReview', 'body' => ['do' => 'delete'], 'selection' => 'required', 'confirm' => 'Delete the checked comments? This cannot be undone.'],
        ]],
      ],
    ];
  }

  /**
   * Implements operation commentsReview.
   *
   * Approves or deletes the comments an editor checked on the screen.
   *
   * @param object $ctx
   * @param array $req  body { do: approve or delete, ids }.
   * @return array  { changed, message }, or a 403/422 response.
   */
  public function commentsReview($ctx, $req) {
    if (!$this->isMod($ctx->user)) { return ['status' => 403, 'body' => ['error' => 'only editors can moderate']]; }
    $b = $req['body'] ?? [];
    $do = $b['do'] ?? null;
    $ids = array_map('strval', is_array($b['ids'] ?? null) ? $b['ids'] : []);
    if (!in_array($do, ['approve', 'delete'], true)) { return ['status' => 422, 'body' => ['error' => 'do is approve or delete']]; }
    $changed = 0;
    $next = [];
    foreach ($this->all($ctx) as $c) {
      if (!in_array($c['id'], $ids, true)) { $next[] = $c; continue; }
      $changed++;
      if ($do === 'approve') { $c['status'] = 'approved'; $next[] = $c; }
    }
    if ($changed) { $ctx->storage->write('comments', $next); }
    return ['changed' => $changed, 'message' => $changed . ($changed === 1 ? ' comment ' : ' comments ') . ($do === 'delete' ? 'deleted' : 'approved')];
  }

  /**
   * Implements operation commentsList.
   *
   * Lists the comments on a page: approved ones for everyone, plus pending ones for moderators and for their own
   * authors. Visitors are refused when the anonymousRead setting is off, because the operation allows optional auth
   * and leaves the filter to this handler; they never get an author's account id.
   *
   * @param object $ctx
   * @param array $req  params and body of the request.
   * @return array  the visible comments, or a 401 response.
   */
  public function commentsList($ctx, $req) {
    if (!$ctx->user && empty($ctx->settings['anonymousRead'])) { return ['status' => 401, 'body' => ['error' => 'sign in to read comments']]; }
    $mod = $this->isMod($ctx->user);
    $shown = array_values(array_filter($this->all($ctx), function ($c) use ($ctx, $req, $mod) {
      return $c['pageId'] === $req['params']['pageId'] && ($c['status'] === 'approved' || $mod || ($ctx->user && $c['authorId'] === $ctx->user['id']));
    }));
    return $ctx->user ? $shown : array_map([self::class, 'publicView'], $shown);
  }

  /**
   * Implements operation commentsCreate.
   *
   * Adds a comment to a page after firing comments.before.create, so other plugins (such as spam-guard) can hold it
   * as pending, edit it or refuse it. A signed-in person's comment is pending when moderation is on and they are not
   * a moderator. A visitor's needs a name and is always pending, whatever another plugin says. comments.after.create
   * fires once it is stored.
   *
   * @param object $ctx
   * @param array $req  params, headers and body { body, name, website } of the request.
   * @return array  the stored comment, or a 401/403/404/422/429 response.
   */
  public function commentsCreate($ctx, $req) {
    $guest = !$ctx->user;
    if ($guest && empty($ctx->settings['guestComments'])) { return ['status' => 401, 'body' => ['error' => 'sign in to comment']]; }
    if (!self::sameSite($ctx, $req)) { return ['status' => 403, 'body' => ['error' => 'Comments can only be sent from this site']]; }
    if (!$ctx->entities->get('page', $req['params']['pageId'])) { return ['status' => 404, 'body' => ['error' => 'no such page']]; }
    $b = is_array($req['body'] ?? null) ? $req['body'] : [];
    $text = function ($v) { return is_scalar($v) ? (string) $v : ''; };
    $body = trim($text($b['body'] ?? ''));
    if ($body === '' || mb_strlen($body) > 2000) { return ['status' => 422, 'body' => ['error' => 'a comment needs 1 to 2000 characters']]; }
    $name = $guest ? trim(preg_replace('/\s+/u', ' ', $text($b['name'] ?? '')) ?? '') : (($ctx->user['displayName'] ?? '') !== '' ? $ctx->user['displayName'] : $ctx->user['name']);
    if ($guest && ($name === '' || mb_strlen($name) > 60)) { return ['status' => 422, 'body' => ['error' => 'a name needs 1 to 60 characters']]; }
    // a field people never see was filled in: answered like any other, and not kept
    if ($guest && $text($b['website'] ?? '') !== '') { return ['id' => null, 'status' => 'pending']; }
    $now = (int) $ctx->now();
    $meta = self::metaOf($ctx);
    if ($guest) {
      if ($now - $meta['windowStart'] >= self::HOUR) { $meta['windowStart'] = $now; $meta['count'] = 0; }
      $cap = (int) ($ctx->settings['maxPerHour'] ?? 0);
      if ($cap > 0 && $meta['count'] >= $cap) { return ['status' => 429, 'body' => ['error' => 'Too many comments in the last hour. Please try again later.']]; }
      $meta['count']++;
    }
    $draft = ['pageId' => $req['params']['pageId'], 'authorId' => $guest ? null : $ctx->user['id'], 'authorName' => $name,
      'body' => $body, 'status' => $guest || (!empty($ctx->settings['moderation']) && !$this->isMod($ctx->user)) ? 'pending' : 'approved'];
    $before = $ctx->hooks->fire('comments.before.create', $draft);
    if (!empty($before['veto'])) { return ['status' => $before['veto']['status'] ?? 422, 'body' => ['error' => $before['veto']['message']]]; }
    $s = $before['subject'];
    $list = $this->all($ctx);
    // Security (moderation): an id is never used twice, so approving or deleting one comment can never reach another
    foreach ($list as $c) { $meta['seq'] = max($meta['seq'], (int) substr((string) $c['id'], 1)); }
    $meta['seq']++;
    $ctx->storage->write('meta', $meta);
    $comment = ['id' => 'c' . $meta['seq'], 'pageId' => $draft['pageId'], 'authorId' => $draft['authorId'], 'authorName' => $draft['authorName'],
      'body' => (string) ($s['body'] ?? $draft['body']), 'status' => ($s['status'] ?? '') === 'pending' ? 'pending' : $draft['status'],
      'at' => gmdate('Y-m-d\TH:i:s', intdiv($now, 1000)) . sprintf('.%03dZ', $now % 1000)];
    $list[] = $comment;
    $ctx->storage->write('comments', $list);
    $ctx->hooks->fire('comments.after.create', $comment);
    return $guest ? self::publicView($comment) : $comment;
  }

  /**
   * Implements operation commentsModerate.
   *
   * Sets a comment to approved or rejected; only admins and editors may do this.
   *
   * @param object $ctx
   * @param array $req  params and body of the request.
   * @return array  the updated comment, or a 403/404/422 response.
   */
  public function commentsModerate($ctx, $req) {
    if (!$this->isMod($ctx->user)) { return ['status' => 403, 'body' => ['error' => 'only editors can moderate']]; }
    $list = $this->all($ctx);
    $i = $this->find($list, $req['params']['id']);
    if ($i === null) { return ['status' => 404, 'body' => ['error' => 'not found']]; }
    if (!in_array($req['body']['status'] ?? null, ['approved', 'rejected'], true)) { return ['status' => 422, 'body' => ['error' => 'status is approved or rejected']]; }
    $list[$i]['status'] = $req['body']['status'];
    $ctx->storage->write('comments', $list);
    return $list[$i];
  }

  /**
   * Implements operation commentsDelete.
   *
   * Deletes a comment when the caller wrote it or is a moderator.
   *
   * @param object $ctx
   * @param array $req  params and body of the request.
   * @return array  { deleted: id }, or a 403/404 response.
   */
  public function commentsDelete($ctx, $req) {
    $list = $this->all($ctx);
    $i = $this->find($list, $req['params']['id']);
    if ($i === null) { return ['status' => 404, 'body' => ['error' => 'not found']]; }
    if ($list[$i]['authorId'] !== $ctx->user['id'] && !$this->isMod($ctx->user)) { return ['status' => 403, 'body' => ['error' => 'not your comment']]; }
    $id = $list[$i]['id'];
    array_splice($list, $i, 1);
    $ctx->storage->write('comments', $list);
    return ['deleted' => $id];
  }

  /**
   * Implements operation commentsRepublish.
   *
   * Lists the pages that still show an erased user's comments in their published copy, so an editor knows what to
   * republish.
   *
   * @param object $ctx
   * @return array  page ids.
   */
  public function commentsRepublish($ctx) { return $ctx->storage->read('republish') ?: []; }

  /**
   * Implements hook page.after.delete.
   *
   * Removes the comments of a deleted page so none are left pointing at nothing.
   *
   * @param object $ctx  subject: the deleted page.
   * @return void
   */
  public function pageAfterDelete($ctx) {
    $list = $this->all($ctx);
    $keep = array_values(array_filter($list, function ($c) use ($ctx) { return $c['pageId'] !== $ctx->subject['id']; }));
    if (count($keep) !== count($list)) {
      $ctx->storage->write('comments', $keep);
      $ctx->log->info('removed ' . (count($list) - count($keep)) . ' comments with page ' . $ctx->subject['id']);
    }
  }

  /**
   * Implements hook render.after.content.
   *
   * Appends the page's approved comments as static HTML when the snapshot setting is on, so published and static
   * copies show them without the API.
   *
   * @param object $ctx  subject: the render state (page, content).
   * @return array|null  the render state with the comments section, or nothing to leave it alone.
   */
  public function renderAfterContent($ctx) {
    if (empty($ctx->settings['snapshot']) || empty($ctx->subject['page'])) { return null; }
    $pid = $ctx->subject['page']['id'];
    $shown = array_filter($this->all($ctx), function ($c) use ($pid) { return $c['pageId'] === $pid && $c['status'] === 'approved'; });
    if (!$shown) { return null; }
    $items = '';
    foreach ($shown as $c) { $items .= '<li><strong>' . $this->esc($c['authorName']) . '</strong> ' . $this->esc($c['body']) . '</li>'; }
    $ctx->subject['content'] .= '<section class="hax-comments" aria-label="Comments"><h2>Comments</h2><ul>' . $items . '</ul></section>';
    return $ctx->subject;
  }

  /**
   * Implements hook render.after.body.
   *
   * Places comments-mount, which puts the thread and its form at the end of each page as the site's front end draws
   * it. A static copy gets the published comments and no form.
   *
   * @param object $ctx  subject: the render context (mode, body).
   * @return array|null  the context with the mount added.
   */
  public function renderAfterBody($ctx) {
    $c = $ctx->subject;
    if (($c['mode'] ?? null) === 'publish') {
      if (empty($ctx->settings['snapshot'])) { return null; }
      $c['body']['end'][] = '<comments-mount hidden></comments-mount>';
      return $c;
    }
    $c['body']['end'][] = '<comments-mount hidden route="' . self::ROUTE . '"' . (!empty($ctx->settings['guestComments']) ? ' guests' : '') . (!empty($ctx->settings['anonymousRead']) ? ' can-read' : '') . '></comments-mount>';
    return $c;
  }

  /**
   * Implements hook user.before.erase.
   *
   * Records, as a transaction mark, the pages that carry the user's approved comments, while the records still exist.
   *
   * @param object $ctx  subject: { userId } of the user being erased.
   * @return void
   */
  public function userBeforeErase($ctx) {
    $uid = $ctx->subject['userId'];
    $pages = [];
    foreach ($this->all($ctx) as $c) { if ($c['authorId'] === $uid && $c['status'] === 'approved') { $pages[$c['pageId']] = true; } }
    $ctx->transaction['marks']['commentsPages'] = array_keys($pages);
  }

  /**
   * Implements hook user.after.erase.
   *
   * Adds the marked pages to the republish list, because core already removed the user's comments from the store but
   * the published copies still name them.
   *
   * @param object $ctx  subject: { userId, removed } with the records core removed; ctx.transaction.marks from user.before.erase.
   * @return void
   */
  public function userAfterErase($ctx) {
    $marked = $ctx->transaction['marks']['commentsPages'] ?? [];
    if (empty($ctx->subject['removed']['comments.comments']) || !$marked) { return; }
    $pages = array_values(array_unique(array_merge($ctx->storage->read('republish') ?: [], $marked)));
    sort($pages);
    $ctx->storage->write('republish', $pages);
    $ctx->log->warn('an erased user had comments; republish the listed pages so the published copies drop them');
  }
}
