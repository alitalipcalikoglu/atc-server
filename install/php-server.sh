#!/bin/bash
# Serves a PHP app: php-fpm runs its code and nginx its files, both as the account of the app and in
# the foreground under this script, which pm2 watches. Neither is a service of the system: an app has
# processes, a socket, sessions and an opcode cache of its own, and no other app reaches them.
# php-server.sh <PHP version> <folder to serve> <folder for its own files> [memory=MB] [upload=MB]
#   [seconds=N] [children=N]
# PORT comes from the panel; the settings of the app are already checked there. So does ATC_PHP_FRONT,
# the word in the name of the header by which Caddy says who asks (src/lib/server/apps/php-front.ts).
set -u

version="${1:?PHP version}" served="${2:?folder}" own="${3:?folder for its own files}"
shift 3
memory=256 upload=64 seconds=60 children=5
for pair in "$@"; do
	case "$pair" in
		memory=* | upload=* | seconds=* | children=*)
			[[ "${pair#*=}" =~ ^[0-9]{1,5}$ ]] || { echo "php-server: $pair is not a number" >&2; exit 64; }
			declare "${pair%%=*}=${pair#*=}"
			;;
		*) echo "php-server: unknown setting $pair" >&2; exit 64 ;;
	esac
done
fpm="/usr/sbin/php-fpm$version"
[ -x "$fpm" ] || { echo "php-server: PHP $version is not installed on this server" >&2; exit 69; }
[ -x /usr/sbin/nginx ] || { echo "php-server: nginx is not installed on this server" >&2; exit 69; }
[[ "${PORT:-}" =~ ^[0-9]+$ ]] || { echo "php-server: PORT is missing" >&2; exit 64; }
# the release itself, not the link to it: this process ends with the release it serves
root="$(realpath -e -- "$served")" && [ -d "$root" ] || { echo "php-server: folder $served is not in the release" >&2; exit 66; }
case "$root" in *[\"\$\;\{\}\\]* | *$'\n'*) echo "php-server: the folder has a character nginx cannot take" >&2; exit 64 ;; esac

# Every program of the server reaches the port: only who knows the word is believed about the visitor,
# and what anybody else says of one does not reach the app.
word="${ATC_PHP_FRONT:-}"
unset ATC_PHP_FRONT
if [[ "$word" =~ ^[0-9a-f]{32}$ ]]; then
	asked="\$http_x_atc_$word" from="X-Atc-$word" hide="fastcgi_param HTTP_X_ATC_${word^^} '' if_not_empty;"
else
	# started by a panel from before there was one
	asked='$http_x_forwarded_for' from='X-Forwarded-For' hide=''
fi

# One folder per process of the app: the stand-in of a deploy runs beside the live one.
state="$own/$PORT"
umask 077
mkdir -p "$state/tmp" "$state/nginx" "$own/sessions" || exit 73
rm -f "$state/php.sock"
front=''
[ -f "$root/index.php" ] && front=' /index.php$is_args$args'

cat > "$state/fpm.conf" <<EOF
[global]
; its own lines go to stderr by -O below: opened by name, stderr fails where it is a socket (pm2's
; is one) and starts the file over where it is a file
error_log = /dev/null
log_level = warning
daemonize = no
log_limit = 8192
process_control_timeout = 10
[app]
listen = $state/php.sock
listen.mode = 0600
pm = ondemand
pm.max_children = $children
pm.process_idle_timeout = 30s
pm.max_requests = 500
request_terminate_timeout = $((seconds + 5))
clear_env = no
catch_workers_output = yes
decorate_workers_output = no
security.limit_extensions = .php
php_value[memory_limit] = ${memory}M
php_value[upload_max_filesize] = ${upload}M
php_value[post_max_size] = $((upload + 1))M
php_value[max_execution_time] = $seconds
php_value[session.save_path] = $own/sessions
php_value[session.gc_probability] = 1
php_value[session.gc_divisor] = 1000
php_value[upload_tmp_dir] = $state/tmp
php_value[sys_temp_dir] = $state/tmp
php_value[display_errors] = off
php_value[log_errors] = on
php_value[error_log] = /dev/stderr
php_value[expose_php] = off
EOF

cat > "$state/nginx.conf" <<EOF
daemon off;
worker_processes 1;
pid $state/nginx.pid;
error_log stderr error;
events { worker_connections 1024; }
http {
	include /etc/nginx/mime.types;
	default_type application/octet-stream;
	access_log off;
	server_tokens off;
	sendfile on;
	keepalive_timeout 65;
	client_body_temp_path $state/nginx/body;
	fastcgi_temp_path $state/nginx/fastcgi;
	proxy_temp_path $state/nginx/proxy;
	scgi_temp_path $state/nginx/scgi;
	uwsgi_temp_path $state/nginx/uwsgi;
	client_max_body_size $((upload + 1))m;
	# who asks and how, as Caddy says it
	set_real_ip_from 127.0.0.1;
	set_real_ip_from ::1;
	real_ip_header $from;
	real_ip_recursive on;
	map "$asked|\$http_x_forwarded_proto" \$https_on { default ''; "~^[^|]+\|https\$" on; }
	map \$https_on \$port_seen { default 80; on 443; }
	map "$asked" \$said_for { default \$http_x_forwarded_for; '' ''; }
	map "$asked" \$said_proto { default \$http_x_forwarded_proto; '' ''; }
	map "$asked" \$said_host { default \$http_x_forwarded_host; '' ''; }
	server {
		listen 127.0.0.1:$PORT;
		server_name _;
		root "$root";
		index index.php index.html;
		absolute_redirect off;
		location / { try_files \$uri \$uri/${front:- =404}; }
		# what a project keeps beside its pages is not for visitors
		location ~ /\.(?!well-known(/|\$)) { return 404; }
		location ~* (^|/)(composer\.(json|lock|phar)|package(-lock)?\.json|artisan|wp-config-sample\.php)\$ { return 404; }
		# never the file; an address the app itself answers may end the same way
		location ~* \.(sql|sqlite3?|db|bak|old|orig|swp|dist|log|ini|ya?ml|sh)\$ { try_files /.none${front:- =404}; }
		# a file somebody uploaded is never run
		location ~* /wp-content/uploads/.*\.ph(p|t|ar)[^/]*(/|\$) { return 404; }
		location ~ [^/]\.php(/|\$) {
			fastcgi_split_path_info ^(.+?\.php)(/.*)\$;
			set \$info \$fastcgi_path_info;
			try_files \$fastcgi_script_name =404;
			include /etc/nginx/fastcgi_params;
			fastcgi_param SCRIPT_FILENAME \$document_root\$fastcgi_script_name;
			fastcgi_param PATH_INFO \$info;
			fastcgi_param HTTPS \$https_on if_not_empty;
			fastcgi_param SERVER_PORT \$port_seen;
			fastcgi_param SERVER_NAME \$host;
			fastcgi_param HTTP_PROXY '';
			fastcgi_param HTTP_X_FORWARDED_FOR \$said_for if_not_empty;
			fastcgi_param HTTP_X_FORWARDED_PROTO \$said_proto if_not_empty;
			fastcgi_param HTTP_X_FORWARDED_HOST \$said_host if_not_empty;
			$hide
			fastcgi_index index.php;
			fastcgi_read_timeout $((seconds + 10))s;
			fastcgi_buffers 16 16k;
			fastcgi_buffer_size 32k;
			fastcgi_pass unix:$state/php.sock;
		}
		# code that is not run under this name (.PHP, .phtml, .phps, .inc) would be sent as text, with
		# the passwords in it
		location ~* \.(ph(p[0-9s]?|t|tml|ar)|inc|module|install)(/|\$) { try_files /.none${front:- =404}; }
	}
}
EOF

# both end together: pm2 starts the script again when either is gone
fpm_pid='' nginx_pid='' watch_pid=''
stop() {
	trap '' TERM INT
	# QUIT lets a request that is running finish
	[ -n "$nginx_pid" ] && kill -QUIT "$nginx_pid" 2>/dev/null
	[ -n "$fpm_pid" ] && kill -QUIT "$fpm_pid" 2>/dev/null
	[ -n "$watch_pid" ] && kill "$watch_pid" 2>/dev/null
	wait
	exit "$1"
}
trap 'stop 0' TERM INT
# what the pages of the app write is readable as usual
umask 022
"$fpm" -F -O -y "$state/fpm.conf" -c "/etc/php/$version/fpm/php.ini" &
fpm_pid=$!
for _ in {1..100}; do
	[ -S "$state/php.sock" ] && break
	kill -0 "$fpm_pid" 2>/dev/null || stop 70
	sleep 0.05
done
# nginx before 1.19.5 has no -e: it says once that it cannot open the log of the system, and goes on
early=()
/usr/sbin/nginx -h 2>&1 | grep -q '^ *-e ' && early=(-e stderr)
# nginx quotes the address of a request that failed, and in the query of one are tokens and names: the
# path alone goes into the log of the app. What cuts it off stays until nginx has said its last
/usr/sbin/nginx "${early[@]}" -p "$state" -c "$state/nginx.conf" \
	2> >(trap '' TERM INT; LC_ALL=C exec sed -u -E \
		-e 's/(request: "[^?]*)\?.*( HTTP\/[0-9.]+")/\1\2/' -e 's/(request: "[A-Z]+ [^ ?]*)\?.*/\1/' \
		-e 's/(referrer: "[^?]*)\?.*/\1"/' >&2) &
nginx_pid=$!
# a security fix replaces a program on the disk, an extension of PHP or a library either of them has
# loaded, and what runs keeps the old one: once that is seen the app starts anew, at a time of its
# own choosing within half an hour. The processes that answer are looked at too: what a page asked
# for (a character set, a resolver of names) is loaded in those alone
replaced() {
	local pid
	for pid in "$1" $(cat /proc/"$1"/task/*/children 2>/dev/null); do
		grep -Eqs ' /(usr|lib|lib64|opt)/.* \(deleted\)$' "/proc/$pid/maps" && return 0
	done
	return 1
}
(
	trap 'kill $! 2>/dev/null; exit 0' TERM INT
	until replaced "$fpm_pid" || replaced "$nginx_pid"; do
		sleep 1800 &
		wait $!
	done
) &
watch_pid=$!
echo "php-server: PHP $version, $root, port $PORT"
wait -n "$fpm_pid" "$nginx_pid" "$watch_pid"
kill -0 "$fpm_pid" 2>/dev/null && kill -0 "$nginx_pid" 2>/dev/null || stop 71
echo 'php-server: PHP, nginx or a library of theirs was updated, starting anew'
stop 0
