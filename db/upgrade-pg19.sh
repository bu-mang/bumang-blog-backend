#!/usr/bin/env bash
# PostgreSQL 15 → 19. 서버의 레포 폴더에서 한 번만 돌린다(2026-12).
#
#   bash db/upgrade-pg19.sh            옮기기 — 끝나면 블로그가 19로 돈다
#   bash db/upgrade-pg19.sh rollback   15로 되돌리기 (19에서 새로 쓴 글 · 로그인 기록은 따라가지 않는다)
#
# 하는 일: 앱 멈춤 → 15 덤프 → 새 볼륨에 19 → 블로그 계정을 일반 계정으로 → 복원 → 표마다 비교 → 앱 켬.
# 옛 볼륨(postgres_data)은 건드리지 않는다. 중간에 실패하면 저절로 15로 되돌린다.
# 새 docker-compose.prod.yaml이 이미 놓여 있어야 한다. 옛 파일은 OLD_COMPOSE로 준다(없으면 git에서 꺼낸다).
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE=.env.production
NEW=docker-compose.prod.yaml
OLD=${OLD_COMPOSE:-docker-compose.pg15.yaml}
DUMP_DIR=${DUMP_DIR:-$HOME/backups}
DB=bumang_blog_db
APP=bumang_blog_backend
dc() { local f=$1; shift; docker-compose -f "$f" --env-file "$ENV_FILE" "$@"; }
# .env를 직접 해석하지 않고(따옴표 · # 처리가 compose와 어긋난다) 지금 앱 컨테이너가 받은 값을 쓴다
env_of() { docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$APP" | sed -n "s/^$1=//p"; }
say() { echo "[$(date +%H:%M:%S)] $*"; }

BLOG_USER=$(env_of POSTGRES_USER); BLOG_PW=$(env_of POSTGRES_PASSWORD); BLOG_DB=$(env_of POSTGRES_DB)
[[ -n $BLOG_USER && -n $BLOG_PW && -n $BLOG_DB ]] || { echo "앱 컨테이너에 POSTGRES_* 값이 없음"; exit 1; }
[[ $BLOG_USER != dbadmin ]] || { echo "블로그 계정 이름이 관리자와 같음"; exit 1; }
[[ -f $OLD ]] || { echo "옛 compose 파일($OLD)이 없음"; exit 1; }

back_to_15() {
  trap - ERR
  say "15로 되돌림"
  docker rm -f "$DB" >/dev/null 2>&1 || true
  dc "$OLD" up -d db
  wait_db "$BLOG_USER"
  dc "$OLD" up -d app
}
wait_db() { for _ in $(seq 60); do docker exec "$DB" pg_isready -h 127.0.0.1 -U "$1" -d postgres >/dev/null 2>&1 && return; sleep 1; done; echo "DB가 안 뜸"; return 1; }
# 표마다 줄 수와 내용 해시, 시퀀스 값 — 두 버전에서 같아야 한다
fingerprint() {
  docker exec -i "$DB" psql -X -v ON_ERROR_STOP=1 -U "$1" -d "$BLOG_DB" -At <<'SQL'
set timezone='UTC'; set extra_float_digits=1;
select format('select %L, count(*), md5(coalesce(string_agg(md5(t::text), '''' order by md5(t::text)), '''')) from %I.%I t;', tablename, schemaname, tablename)
from pg_tables where schemaname='public' order by tablename
\gexec
select sequencename, last_value from pg_sequences where schemaname='public' order by 1;
SQL
}

if [[ ${1:-} == rollback ]]; then back_to_15; exit; fi

docker exec "$DB" postgres --version | grep -q ' 15\.' || { echo "지금 DB가 15가 아님 — 이미 옮겼나?"; exit 1; }
PROJECT=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$DB")
VOLUME=${PROJECT}_postgres19_data
if docker volume inspect "$VOLUME" >/dev/null 2>&1; then
  echo "새 볼륨 $VOLUME이 이미 있음 — 앞선 시도의 것이면 지우고 다시"; exit 1
fi
umask 077
if [[ ! -s .env.db ]]; then
  echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)" > .env.db
  say "관리자 비밀번호를 만들어 .env.db에 적음"
fi
dc "$NEW" config -q
docker pull -q postgres:19-alpine >/dev/null

mkdir -p "$DUMP_DIR"
DUMP=$DUMP_DIR/pg15-final-$(date +%Y%m%d-%H%M%S).sql
trap back_to_15 ERR
say "앱 멈춤"; dc "$OLD" stop app
say "15 덤프"; docker exec "$DB" pg_dump -U "$BLOG_USER" --no-owner --no-privileges "$BLOG_DB" > "$DUMP"
tail -5 "$DUMP" | grep -q 'PostgreSQL database dump complete'
BEFORE=$(fingerprint "$BLOG_USER")

[[ $(docker exec "$DB" postgres --version) == *" 15."* ]]
say "19 시작"; docker rm -f "$DB" >/dev/null; dc "$NEW" up -d db; wait_db dbadmin
docker exec -i "$DB" psql -X -q -v ON_ERROR_STOP=1 -U dbadmin -d postgres -v u="$BLOG_USER" -v p="$BLOG_PW" -v d="$BLOG_DB" <<'SQL'
create role :"u" login password :'p' nosuperuser nocreatedb nocreaterole;
create database :"d" owner :"u";
revoke connect on database :"d" from public;
revoke connect on database postgres from public;
SQL
say "복원"; docker exec -i "$DB" psql -X -q -v ON_ERROR_STOP=1 --single-transaction -U "$BLOG_USER" -d "$BLOG_DB" < "$DUMP" >/dev/null
docker exec "$DB" vacuumdb -q --analyze-only -U dbadmin "$BLOG_DB"
AFTER=$(fingerprint "$BLOG_USER")
if [[ $BEFORE != "$AFTER" ]]; then diff <(echo "$BEFORE") <(echo "$AFTER") || true; echo "옮긴 데이터가 다름"; false; fi
say "표 · 시퀀스 $(echo "$AFTER" | wc -l | tr -d ' ')줄 모두 같음"
# 앱과 같은 길(비밀번호를 묻는 컨테이너 주소)로 접속되는지 — 127.0.0.1은 비밀번호를 안 물어 확인이 안 된다
docker exec -e PGPASSWORD="$BLOG_PW" "$DB" sh -c 'psql -X -h "$(hostname -i | cut -d" " -f1)" -U "$0" -d "$1" -Atc "select 1"' "$BLOG_USER" "$BLOG_DB" >/dev/null
say "블로그 계정 비밀번호로 접속됨"
gzip "$DUMP"

say "앱 켬"; dc "$NEW" up -d app
app_ok() {
  for _ in $(seq 60); do
    docker exec "$APP" node -e 'fetch("http://127.0.0.1:4001/posts?page=1&limit=1").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' >/dev/null 2>&1 && return
    sleep 1
  done
  echo "앱이 글 목록을 못 줌"; docker logs --tail 20 "$APP"; return 1
}
app_ok
say "앱이 글 목록을 줌"
trap - ERR
say "끝 — 마지막 덤프: $DUMP.gz"
