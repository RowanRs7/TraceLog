SELECT to_jsonb(t) || jsonb_build_object('kind','todo','ref',id,'at',coalesce(completed_at,created_at))
FROM todos t
WHERE ((created_at >= $1 AND created_at < $2) OR (completed_at >= $1 AND completed_at < $2))
  AND ($3::text IS NULL OR $3='todo')
  AND ($4::text IS NULL OR title ILIKE $4 OR notes ILIKE $4)
UNION ALL
SELECT to_jsonb(e) || jsonb_build_object('kind','event','ref',id,'at',occurred_at)
FROM raw_events e
WHERE occurred_at >= $1 AND occurred_at < $2
  AND ($3 IS NULL OR split_part(source_type,'_',1)=$3)
  AND ($4 IS NULL OR title ILIKE $4 OR content_text ILIKE $4)
