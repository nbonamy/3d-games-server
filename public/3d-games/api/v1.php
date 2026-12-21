<?php
declare(strict_types=1);

ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
umask(0077);

const GAMES = ['rainline', 'alpenglow', 'rift', 'snooker'];
const TTL = 900;
const MAX_BYTES = 524288;
const KEEP = 20;

function respond(array $data, int $status = 200): never {
    http_response_code($status);
    echo json_encode($data, JSON_THROW_ON_ERROR);
    exit;
}
function fail(int $code, string $reason): never {
    respond(['error' => $reason], $code);
}
function check(bool $valid, string $field): void {
    if (!$valid) fail(400, 'Invalid ' . $field);
}
function uuid(mixed $value): bool {
    return is_string($value) && preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/D', $value) === 1;
}
function body(int $limit): array {
    $type = strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0]));
    if ($type !== 'application/json') fail(415, 'Expected JSON');
    if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > $limit) fail(413, 'Request too large');
    $raw = file_get_contents('php://input', false, null, 0, $limit + 1);
    if (strlen($raw) > $limit) fail(413, 'Request too large');
    $data = json_decode($raw, true, 10);
    check(is_array($data) && !array_is_list($data), 'JSON');
    return $data;
}

function secret(string $dir): string {
    $key = getenv('ARCADE_SECRET') ?: (parse_ini_file($dir . '/.env', false, INI_SCANNER_RAW)['ARCADE_SECRET'] ?? '');
    if (!preg_match('/^[a-f0-9]{64}$/D', $key)) fail(503, 'Service not configured');
    return $key;
}

// Use a keyed pseudonym in storage. The UUID only travels in the session body.
function sessionToken(string $uuid, string $key): string {
    $owner = hash_hmac('sha256', 'player:' . $uuid, $key);
    $payload = $owner . '.' . (time() + TTL);
    return $payload . '.' . hash_hmac('sha256', 'session:' . $payload, $key);
}
function identity(string $key): ?string {
    $header = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
    if ($header === '') return null;
    if (!preg_match('/^Bearer ([a-f0-9]{64})\.([0-9]{10})\.([a-f0-9]{64})$/D', $header, $m)
        || (int)$m[2] <= time()
        || !hash_equals(hash_hmac('sha256', 'session:' . $m[1] . '.' . $m[2], $key), $m[3])) {
        fail(401, 'Invalid or expired session');
    }
    return $m[1];
}

function database(string $dir): PDO {
    $db = new PDO('sqlite:' . $dir . '/scores.sqlite', null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_TIMEOUT => 5,
    ]);
    $db->exec('CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, game TEXT NOT NULL, board TEXT NOT NULL, metric TEXT NOT NULL,
        owner TEXT NOT NULL, run_id TEXT NOT NULL, digest TEXT NOT NULL, name TEXT NOT NULL,
        value INTEGER NOT NULL, sort INTEGER NOT NULL, created INTEGER NOT NULL,
        splits TEXT NOT NULL, ghost BLOB,
        UNIQUE (game, board, metric, owner, run_id)
    );
    CREATE INDEX IF NOT EXISTS personal ON runs(game, board, metric, owner, sort, created, id);
    CREATE INDEX IF NOT EXISTS leaderboard ON runs(game, board, metric, sort, created, id);
    CREATE TABLE IF NOT EXISTS limits (bucket TEXT PRIMARY KEY, expires INTEGER NOT NULL, hits INTEGER NOT NULL)');
    return $db;
}
function query(PDO $db, string $sql, array $args = []): PDOStatement {
    $stmt = $db->prepare($sql);
    $stmt->execute($args);
    return $stmt;
}
function throttle(PDO $db, string $key, string $action): void {
    $window = intdiv(time(), 600);
    $bucket = hash_hmac('sha256', $action . ':' . $window . ':' . $_SERVER['REMOTE_ADDR'], $key);
    $hits = query($db, 'INSERT INTO limits VALUES (?, ?, 1)
        ON CONFLICT(bucket) DO UPDATE SET hits = hits + 1 RETURNING hits',
        [$bucket, ($window + 1) * 600])->fetchColumn();
    if ($hits === 1) query($db, 'DELETE FROM limits WHERE expires <= ?', [time()]);
    if ($hits > 120) {
        header('Retry-After: ' . (600 - time() % 600));
        fail(429, 'Please try later');
    }
}
function game(array $input): string {
    $game = $input['game'] ?? null;
    check(in_array($game, GAMES, true), 'game');
    return $game;
}
function board(array $input): array {
    $game = game($input);
    $board = $input['board'] ?? null;
    $metric = $input['metric'] ?? null;
    check(is_string($board) && preg_match('/^[a-z0-9][a-z0-9-]{0,63}$/D', $board) === 1, 'board');
    check(in_array($metric, ['time', 'points'], true), 'metric');
    return [$game, $board, $metric];
}
function validateGhost(mixed $ghost): void {
    check(is_array($ghost) && count($ghost) === 2 && ($ghost['version'] ?? null) === 1, 'ghost');
    $frames = $ghost['frames'] ?? null;
    check(is_array($frames) && array_is_list($frames) && count($frames) >= 2 && count($frames) <= 5000, 'frames');
    $last = -1;
    $width = null;
    foreach ($frames as $frame) {
        check(is_array($frame) && array_is_list($frame), 'frame');
        $width ??= count($frame);
        check($width >= 2 && $width <= 16 && count($frame) === $width, 'frame width');
        check(is_int($frame[0]) && $frame[0] > $last && $frame[0] <= 3600000, 'timestamp');
        $last = $frame[0];
        foreach ($frame as $v) check((is_float($v) || is_int($v)) && abs($v) <= 10000000, 'sample');
    }
}
function validateRun(array $input): void {
    check(uuid($input['runId'] ?? null), 'runId');
    $name = $input['name'] ?? null;
    check(is_string($name) && preg_match('/^[A-Z0-9]{3}$/D', $name) === 1, 'name');
    $value = $input['value'] ?? null;
    $time = $input['metric'] === 'time';
    check(is_int($value) && ($time ? $value >= 1000 && $value <= 3600000 : $value >= 0 && $value <= 100000000), 'value');
    $splits = $input['splits'] ?? [];
    check(is_array($splits) && array_is_list($splits) && count($splits) <= 64, 'splits');
    $last = 0;
    foreach ($splits as $split) {
        check(is_int($split) && $split > $last && $split <= ($time ? $value : 3600000), 'split');
        $last = $split;
    }
    if (isset($input['ghost'])) validateGhost($input['ghost']);
}

// A lower sort key always wins. A tie goes to the first submission.
function scores(PDO $db, array $board, ?string $owner): never {
    $scope = $_GET['scope'] ?? 'all';
    check(in_array($scope, ['all','mine'], true), 'scope');
    if ($scope === 'mine' && !$owner) fail(401, 'Session required');
    $limit = $_GET['limit'] ?? '10';
    check(is_string($limit) && preg_match('/^[1-9][0-9]?$/D', $limit) && (int)$limit <= 50, 'limit');
    $sql = 'SELECT id, name, value, created, splits, ghost IS NOT NULL AS hasGhost, owner
        FROM runs r WHERE game=? AND board=? AND metric=?';
    if ($scope === 'mine') {
        $sql .= ' AND owner=?';
        $board[] = $owner;
    } else {
        $sql .= ' AND id=(SELECT id FROM runs p WHERE p.game=r.game AND p.board=r.board
            AND p.metric=r.metric AND p.owner=r.owner ORDER BY sort,created,id LIMIT 1)';
    }
    $rows = query($db, $sql . ' ORDER BY sort,created,id LIMIT ' . $limit, $board);
    $list = [];
    foreach ($rows as $row) {
        $row['rank'] = count($list) + 1;
        $row['mine'] = $owner === $row['owner'];
        unset($row['owner']);
        $row['hasGhost'] = (bool)$row['hasGhost'];
        $row['splits'] = json_decode($row['splits']);
        $list[] = $row;
    }
    respond(['scores' => $list]);
}
function submit(PDO $db, string $owner, array $data): never {
    $board = board($data);
    validateRun($data);
    $key = [...$board, $owner];
    $sort = $data['metric'] === 'time' ? $data['value'] : -$data['value'];
    $trail = isset($data['ghost']) ? gzencode(json_encode($data['ghost'], JSON_THROW_ON_ERROR), 5) : null;
    $splits = json_encode($data['splits'] ?? []);
    $digest = hash('sha256', $data['name'] . ':' . $sort . ':' . $splits . ':' . $trail);
    $db->exec('BEGIN IMMEDIATE');
    $old = query($db, 'SELECT id,digest FROM runs WHERE game=? AND board=? AND metric=? AND owner=? AND run_id=?',
        [...$key, $data['runId']])->fetch();
    if ($old && !hash_equals($digest, $old['digest'])) {
        $db->exec('ROLLBACK');
        fail(409, 'Run ID already used');
    }
    $id = $old['id'] ?? bin2hex(random_bytes(16));
    if (!$old) {
        $created = (int)(microtime(true) * 1000000);
        query($db, 'INSERT INTO runs (id,game,board,metric,owner,run_id,digest,name,value,sort,created,splits,ghost)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', [
            $id, ...$key, $data['runId'], $digest, $data['name'], $data['value'], $sort, $created, $splits, $trail,
        ]);
        query($db, 'DELETE FROM runs WHERE id IN (SELECT id FROM runs WHERE game=? AND board=? AND metric=? AND owner=?
            ORDER BY sort,created,id LIMIT -1 OFFSET ' . KEEP . ')', $key);
    }
    $rank = query($db, 'SELECT COUNT(DISTINCT owner) + 1 FROM runs WHERE game=? AND board=? AND metric=?
        AND owner<>? AND (sort,created,id) < (SELECT sort,created,id FROM runs WHERE id=?)', [...$key,$id])->fetchColumn();
    $top = query($db, 'SELECT id FROM runs WHERE game=? AND board=? AND metric=? AND owner=? ORDER BY sort,created,id', $key)
        ->fetchAll(PDO::FETCH_COLUMN);
    $personal = array_search($id, $top, true);
    $db->exec('COMMIT');
    respond(['id' => $personal === false ? null : $id, 'rank' => $personal === 0 ? $rank : null,
        'personalRank' => $personal === false ? null : $personal + 1], $old ? 200 : 201);
}

try {
    $action = $_GET['action'] ?? '';
    $methods = ['session'=>'POST', 'submit'=>'POST', 'scores'=>'GET', 'ghost'=>'GET'];
    if (!is_string($action) || !isset($methods[$action])) fail(404, 'Unknown endpoint');
    if ($_SERVER['REQUEST_METHOD'] !== $methods[$action]) {
        header('Allow: ' . $methods[$action]);
        fail(405, 'Method not allowed');
    }
    $dir = getenv('ARCADE_STORAGE') ?: __DIR__ . '/private';
    $key = secret($dir);
    $db = database($dir);
    if ($action === 'session') {
        throttle($db, $key, $action);
        $player = body(512)['playerId'] ?? null;
        check(uuid($player), 'playerId');
        respond(['token' => sessionToken($player, $key), 'expiresIn' => TTL]);
    }
    if ($action === 'ghost') {
        $id = $_GET['id'] ?? null;
        check(is_string($id) && preg_match('/^[a-f0-9]{32}$/D', $id) === 1, 'id');
        $trail = query($db, 'SELECT ghost FROM runs WHERE game=? AND id=?', [game($_GET), $id])->fetchColumn();
        if (!$trail) fail(404, 'Ghost unavailable');
        respond(['ghost' => json_decode(gzdecode($trail), true, 10, JSON_THROW_ON_ERROR)]);
    }
    $owner = identity($key);
    if ($action === 'scores') scores($db, board($_GET), $owner);
    if (!$owner) fail(401, 'Session required');
    throttle($db, $key, $action);
    submit($db, $owner, body(MAX_BYTES));
} catch (Throwable $e) {
    error_log('Arcade: ' . $e->getMessage());
    fail(503, 'Service unavailable');
}
