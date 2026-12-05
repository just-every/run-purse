-- Installation-local decision. Health admits a fresh DB before an owner exists.
-- Only the original signed-in owner can consume the pending decision.
CREATE TABLE p_first_content (
 id INTEGER PRIMARY KEY CHECK (id=1),
 pending INTEGER NOT NULL CHECK (pending IN (-1,0,1))
);
INSERT INTO p_first_content(id,pending) VALUES(1,-1);
