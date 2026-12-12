CREATE TABLE unn_english_text (
    kind text NOT NULL CHECK (kind IN ('subject', 'building', 'room')),
    original text NOT NULL,
    translation text NOT NULL,
    PRIMARY KEY (kind, original)
);

CREATE FUNCTION unn_english(text, text) RETURNS text
    LANGUAGE sql STABLE STRICT AS $$
        SELECT translation FROM unn_english_text WHERE kind = $1 AND original = $2
    $$;
