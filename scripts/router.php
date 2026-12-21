<?php
// The CLI server ignores Apache access rules. Only serve release files.
$path = rawurldecode(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH));
if ($path === '/') {
    header('Location: /3d-games/');
    exit;
}
$site = '~^/3d-games/(?:index\.html|licenses\.txt|assets/[\w.-]+|api/(?:client\.js|v1\.php))?$~D';
$game = '~^/3d-games/(?:rainline|alpenglow|rift|snooker)/[a-zA-Z0-9_./-]*$~D';
if (str_contains($path, '..') || !(preg_match($site, $path) || preg_match($game, $path))) {
    http_response_code(404);
    exit;
}
return false;
