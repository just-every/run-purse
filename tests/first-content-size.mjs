import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = dirname(createRequire(import.meta.url).resolve('@runeditrun/rer/package.json'));
const { schemaFromMigrations } = await import(pathToFileURL(join(root, 'cli/size/schema.mjs')));
const { measureStatements } = await import(pathToFileURL(join(root, 'cli/size/statements.mjs')));

export async function verifyFirstContentSize(h, phase) {
    const { value: sql } = await h.send('/fixture/statements');
    const { db } = await schemaFromMigrations('migrations/core');
    try {
        // The released wrapper creates its private receipt table before the native hook.
        const { sql: receipt } = await h.db.prepare("SELECT sql FROM sqlite_schema WHERE name='rer_first_run'").first();
        db.exec(receipt);
        const prefix = phase === 'health' ? 'UPDATE p_first_content SET pending=0' : 'INSERT INTO p_guard SELECT 0';
        assert.ok(sql.filter(text => text.startsWith(prefix)).length > 1, 'Occupancy is checked in bounded statements');
        const statements = sql.filter(text => text.startsWith(prefix) || text.startsWith('SELECT 1 WHERE') ||
            text.startsWith('SELECT json_group_array') || text.includes('FROM pragma_table_list') || text.startsWith('UPDATE p_first_content SET pending=1'));
        const sizes = measureStatements(db, statements.map((sql, i) => ({ name: phase + i, sql })), { exact: true });
        assert.ok(sizes.every(row => row.ok), JSON.stringify(sizes));
        console.log(phase + ' native occupancy on migrated D1: ' + sizes.length + ' statements, largest ' +
            Math.max(...sizes.map(row => row.fromItems)) + ' FROM items, maximum expression depth ' + Math.max(...sizes.map(row => row.depth)));
    } finally { db.close(); }
}
