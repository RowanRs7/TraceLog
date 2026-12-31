-- Group before applying the keyset boundary so a chat never reappears on page two.
WITH hits AS (
  SELECT id, occurred_at AS at,
    CASE WHEN source_type='feishu_chat' THEN
      coalesce(raw_payload->'_meta'->>'chat_id',raw_payload->>'chat_id',id::text) END AS chat
  FROM raw_events
  WHERE ($1='all' OR split_part(source_type,'_',1)=$1)
    AND ($2::text IS NULL OR scope_name=$2)
    AND ($3::text IS NULL OR title ILIKE '%'||$3||'%' OR content_text ILIKE '%'||$3||'%' OR raw_payload::text ILIKE '%'||$3||'%')
    AND ($4::timestamptz IS NULL OR occurred_at >= $4) AND ($5::timestamptz IS NULL OR occurred_at < $5)
), batches AS (
  SELECT array_agg(id ORDER BY at,id) ids, max(at) at
  FROM hits WHERE chat IS NOT NULL GROUP BY chat,date_bin('15 minutes',at,'2000-01-01'::timestamptz)
), combined AS (
  SELECT id, at, 'event' kind, NULL::uuid[] ids FROM hits WHERE chat IS NULL
  UNION ALL SELECT ids[cardinality(ids)],at,'event',ids FROM batches
  UNION ALL SELECT id,completed_at,'todo',NULL FROM todos
    WHERE status='done' AND $1 IN ('todo','all') AND ($2 IS NULL OR $2='待办')
      AND ($3 IS NULL OR title ILIKE '%'||$3||'%' OR notes ILIKE '%'||$3||'%')
      AND ($4 IS NULL OR completed_at >= $4) AND ($5 IS NULL OR completed_at < $5)
), page AS (
  SELECT * FROM combined WHERE $6::timestamptz IS NULL OR (at,id)<($6,$7::uuid)
  ORDER BY at DESC,id DESC LIMIT $8
)
SELECT jsonb_build_object('id',p.id,'at',p.at,'kind',p.kind) ||
  CASE WHEN kind='todo' THEN jsonb_build_object('todo',to_jsonb(t))
  ELSE jsonb_build_object('ev',jsonb_build_object('id',e.id,'source_type',source_type,'title',e.title,
    'source_uid',source_uid,'occurred_at',occurred_at,'collected_at',collected_at,'scope_name',scope_name,
    'content_text',left(content_text,240),'content_hash',content_hash),
    'group',CASE WHEN ids IS NOT NULL THEN jsonb_build_object('count',cardinality(ids),'first_id',ids[1],
       'last_id',p.id,'ids',ids) END) END
FROM page p LEFT JOIN todos t ON p.kind='todo' AND p.id=t.id
LEFT JOIN raw_events e ON p.kind='event' AND p.id=e.id ORDER BY p.at DESC,p.id DESC
