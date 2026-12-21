#!/usr/bin/env bash
# A Git server of one's own for the OS test: Gitea on https with a certificate of a made-up company
# authority that the system trusts (as a company would set it up), LFS on, and the projects the panel
# has to install from it: a monorepo, a private submodule, a file in LFS and a start command.
# Usage: gitea.sh <host> <port> <workdir>; prints the access token of the user `os`.
set -euo pipefail
host=$1; port=$2; work=$3; image=${GITEA_IMAGE:-gitea/gitea:1.24}
name=${GITEA_CONTAINER:-os-gitea}
mkdir -p "$work/certs"; cd "$work"

# the authority and the server's certificate
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=OS test authority" \
	-keyout certs/ca.key -out certs/ca.pem >/dev/null 2>&1
openssl req -newkey rsa:2048 -nodes -subj "/CN=$host" -keyout certs/key.pem -out certs/req.pem >/dev/null 2>&1
printf 'subjectAltName=DNS:%s,DNS:localhost,IP:127.0.0.1\n' "$host" >certs/ext
openssl x509 -req -in certs/req.pem -CA certs/ca.pem -CAkey certs/ca.key -CAcreateserial -days 30 \
	-extfile certs/ext -out certs/cert.pem >/dev/null 2>&1
chmod 644 certs/*.pem
if [ -z "${GITEA_NO_TRUST:-}" ]; then
	cp certs/ca.pem /usr/local/share/ca-certificates/os-test-authority.crt
	update-ca-certificates >/dev/null
	grep -q " $host\$" /etc/hosts || echo "127.0.0.1 $host" >>/etc/hosts
fi

docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" -p "127.0.0.1:$port:3000" -v "$work/certs:/certs:ro" \
	-e GITEA__security__INSTALL_LOCK=true \
	-e GITEA__database__DB_TYPE=sqlite3 \
	-e GITEA__server__PROTOCOL=https \
	-e GITEA__server__CERT_FILE=/certs/cert.pem -e GITEA__server__KEY_FILE=/certs/key.pem \
	-e "GITEA__server__ROOT_URL=https://$host:$port/" \
	-e GITEA__server__LFS_START_SERVER=true \
	-e GITEA__service__DISABLE_REGISTRATION=true \
	"$image" >/dev/null
for _ in $(seq 1 90); do
	curl -sf --cacert certs/ca.pem "https://$host:$port/api/v1/version" >/dev/null && break
	sleep 1
done
docker exec -u git "$name" gitea admin user create --username os --password 'Os-test-gitea-2026' \
	--email os@example.test --admin --must-change-password=false >/dev/null
token=$(docker exec -u git "$name" gitea admin user generate-access-token --username os \
	--token-name panel --scopes all --raw)

api() {
	curl -sf --cacert certs/ca.pem -H "authorization: token $token" -H 'content-type: application/json' "$@"
}
g() { git -c "http.extraHeader=Authorization: token $token" -c "http.sslCAInfo=$work/certs/ca.pem" "$@"; }
# <repo>: a private repository of the folder of the same name, its git already made by the caller
publish() {
	api -X POST "https://$host:$port/api/v1/user/repos" \
		-d "{\"name\":\"$1\",\"private\":true,\"default_branch\":\"main\"}" >/dev/null
	# a submodule is only in the index: its folder is not there to add. LFS takes the user and token
	# of the address; with the token header git sends it asks no further and is refused
	(cd "$1" && git add -A -- . ':(exclude)lib' && git -c user.name=os -c user.email=os@example.test commit -qm start \
		&& git -c "http.sslCAInfo=$work/certs/ca.pem" -c lfs.locksverify=false push -q "https://os:$token@$host:$port/os/$1.git" main)
}
# <text> <name>: an app that answers on its port with the text
server() {
	printf '{"name":"%s","version":"1.0.0","scripts":{"start":"node server.js"}}\n' "$2" >package.json
	printf 'const text = %s;\nrequire("node:http").createServer((_, res) => res.end(text)).listen(process.env.PORT || 3000);\n' "$1" >server.js
}

rm -rf lib mono sub lfs py
# a private library, only reachable with the account
mkdir lib && (cd lib && git init -q -b main && printf 'module.exports = "from the private library";\n' >index.js)
publish lib
# a monorepo: the app is in apps/web
mkdir -p mono/apps/web mono/apps/other && (cd mono && git init -q -b main && echo 'not this one' >apps/other/README \
	&& cd apps/web && server '"monorepo web"' web)
publish mono
# a private submodule: the app prints what the library says
mkdir sub && (cd sub && git init -q -b main && server 'require("./lib/index.js")' sub \
	&& printf '[submodule "lib"]\n\tpath = lib\n\turl = https://%s:%s/os/lib.git\n' "$host" "$port" >.gitmodules \
	&& git update-index --add --cacheinfo "160000,$(g ls-remote "https://$host:$port/os/lib.git" main | cut -f1),lib")
publish sub
if [ -z "${GITEA_SKIP_LFS:-}" ]; then
	command -v git-lfs >/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git-lfs >/dev/null
	# a file in LFS that the app reads
	mkdir lfs && (cd lfs && git init -q -b main && git lfs install --local >/dev/null \
		&& server 'require("node:fs").readFileSync(__dirname + "/assets/hello.txt", "utf8")' lfs \
		&& git lfs track 'assets/*.txt' >/dev/null && mkdir assets && echo 'served from LFS' >assets/hello.txt)
	publish lfs
fi
# not Node: a start command
mkdir py && (cd py && git init -q -b main && echo '<h1>python here</h1>' >index.html)
publish py
echo "$token"
