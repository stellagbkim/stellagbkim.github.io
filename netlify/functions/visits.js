// Netlify Function: 방문자(고유) 집계
// 브라우저 → 이 함수 → Supabase 순서로 동작합니다.
//  - POST: 익명 방문자 ID(visitor_id)를 받아, 처음 보는 ID면 저장(새 방문자). 항상 총 고유 방문자 수를 반환
//  - GET : 저장 없이 현재 총 고유 방문자 수만 반환
//
// 환경변수(Netlify): SUPABASE_URL, SUPABASE_SERVICE_KEY  (방명록/응원과 공유)
// 사전 준비(SQL):
//   create table if not exists page_views (
//     id bigint generated always as identity primary key,
//     visitor_id text unique not null,
//     created_at timestamptz default now()
//   );

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY;
const TABLE = "page_views";

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
};

function sbHeaders() {
  return {
    "apikey": SUPABASE_SERVICE_KEY,
    "Authorization": "Bearer " + SUPABASE_SERVICE_KEY,
    "Content-Type": "application/json"
  };
}

function enc(v) { return encodeURIComponent(v); }

// 총 고유 방문자 수 반환 (count=exact 헤더로 정확한 개수만 받음)
async function getCount() {
  const res = await fetch(
    SUPABASE_URL + "/rest/v1/" + TABLE + "?select=id",
    { headers: Object.assign(sbHeaders(), { "Prefer": "count=exact", "Range": "0-0" }) }
  );
  // 206(Partial Content) 또는 200 모두 정상. Content-Range 헤더 끝에 총 개수가 담김: "0-0/1234"
  const range = res.headers.get("content-range") || "";
  const total = range.includes("/") ? parseInt(range.split("/")[1], 10) : 0;
  if (Number.isNaN(total)) return 0;
  return total;
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: JSON_HEADERS, body: "" };
  }

  if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
    return {
      statusCode: 500,
      headers: JSON_HEADERS,
      body: JSON.stringify({ error: "서버 환경변수(SUPABASE_URL / SUPABASE_SERVICE_KEY)가 설정되지 않았습니다." })
    };
  }

  try {
    // ===== 현재 방문자 수만 조회 (GET) =====
    if (event.httpMethod === "GET") {
      const total = await getCount();
      return { statusCode: 200, headers: JSON_HEADERS, body: JSON.stringify({ total }) };
    }

    // ===== 방문 기록 (POST) =====
    if (event.httpMethod === "POST") {
      let payload;
      try {
        payload = JSON.parse(event.body || "{}");
      } catch (e) {
        return { statusCode: 400, headers: JSON_HEADERS, body: JSON.stringify({ error: "잘못된 요청 형식입니다." }) };
      }

      const visitorId = typeof payload.visitor_id === "string" ? payload.visitor_id.trim() : "";
      if (!visitorId || visitorId.length > 64) {
        return { statusCode: 400, headers: JSON_HEADERS, body: JSON.stringify({ error: "방문자 식별값이 올바르지 않습니다." }) };
      }

      // 이미 기록된 방문자인지 확인
      const checkRes = await fetch(
        SUPABASE_URL + "/rest/v1/" + TABLE + "?select=id&visitor_id=eq." + enc(visitorId),
        { headers: sbHeaders() }
      );
      if (!checkRes.ok) {
        const text = await checkRes.text();
        return { statusCode: 502, headers: JSON_HEADERS, body: JSON.stringify({ error: "조회 실패", detail: text }) };
      }
      const existing = await checkRes.json();

      let isNew = false;
      if (existing.length === 0) {
        // 처음 보는 방문자 → 저장. unique 제약으로 동시요청 시 중복은 DB가 막음
        const insRes = await fetch(SUPABASE_URL + "/rest/v1/" + TABLE, {
          method: "POST",
          headers: Object.assign(sbHeaders(), { "Prefer": "resolution=ignore-duplicates" }),
          body: JSON.stringify({ visitor_id: visitorId })
        });
        // 중복(409)은 정상 처리로 간주
        if (insRes.ok || insRes.status === 409) {
          isNew = insRes.ok && insRes.status !== 409;
        } else {
          const text = await insRes.text();
          return { statusCode: 502, headers: JSON_HEADERS, body: JSON.stringify({ error: "저장 실패", detail: text }) };
        }
      }

      const total = await getCount();
      return { statusCode: 200, headers: JSON_HEADERS, body: JSON.stringify({ ok: true, isNew, total }) };
    }

    return { statusCode: 405, headers: JSON_HEADERS, body: JSON.stringify({ error: "허용되지 않은 메서드입니다." }) };
  } catch (err) {
    return { statusCode: 500, headers: JSON_HEADERS, body: JSON.stringify({ error: "서버 오류", detail: String(err) }) };
  }
};
