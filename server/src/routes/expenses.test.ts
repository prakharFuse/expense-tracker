/**
 * Expenses API contract tests. No test-framework dependency — Node's built-in
 * test runner + an ephemeral in-process Express server on an in-memory SQLite DB.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express from 'express';
import expensesRouter from './expenses.js';
import { formatMoney } from '../lib/money.js';

// Isolated throwaway DB — set before the first getDb() call (handlers call
// getDb() lazily, so setting it here, before any request, is enough).
process.env.EXPENSE_DB_PATH = ':memory:';

function makeApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use('/api/expenses', expensesRouter);
  return app;
}

const app = makeApp();

async function call(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json };
  } finally {
    server.close();
  }
}

test('GET /api/expenses lists the seeded expenses', async () => {
  const res = await call('GET', '/api/expenses');
  assert.equal(res.status, 200);
  const expenses = (res.json as { expenses: unknown[] }).expenses;
  assert.ok(Array.isArray(expenses));
  assert.ok(expenses.length > 0, 'seed data is present');
});

test('POST /api/expenses creates an expense', async () => {
  const res = await call('POST', '/api/expenses', {
    description: 'Lunch',
    amount_cents: 2500,
    paid_by: 'alice',
    participants: ['alice', 'bob'],
    category: 'Food',
    spent_on: '2024-06-01',
  });
  assert.equal(res.status, 201);
  const created = res.json as { id: number; amount_cents: number };
  assert.ok(created.id > 0);
  assert.equal(created.amount_cents, 2500);
});

test('POST /api/expenses rejects missing fields with 400', async () => {
  const res = await call('POST', '/api/expenses', { description: 'Incomplete' });
  assert.equal(res.status, 400);
});

test('POST /api/expenses rejects a non-positive amount with 400', async () => {
  const res = await call('POST', '/api/expenses', {
    description: 'Free thing',
    amount_cents: 0,
    paid_by: 'alice',
    participants: ['alice'],
    category: 'Misc',
    spent_on: '2024-06-02',
  });
  assert.equal(res.status, 400);
});

test('POST /api/expenses rejects empty participants with 400', async () => {
  const res = await call('POST', '/api/expenses', {
    description: 'Nobody',
    amount_cents: 500,
    paid_by: 'alice',
    participants: [],
    category: 'Misc',
    spent_on: '2024-06-02',
  });
  assert.equal(res.status, 400);
});

test('GET /api/expenses/:id returns 404 for a missing expense', async () => {
  const res = await call('GET', '/api/expenses/999999');
  assert.equal(res.status, 404);
  assert.equal((res.json as { error: string }).error, 'Expense not found');
});

test('GET /api/expenses/stats returns totals by category with formatted amounts', async () => {
  const res = await call('GET', '/api/expenses/stats');
  assert.equal(res.status, 200);
  const body = res.json as {
    totalCents: number;
    totalFormatted: string;
    byCategory: { category: string; total: number; totalFormatted: string }[];
  };
  assert.ok(body.totalCents > 0);
  assert.equal(body.totalFormatted, formatMoney(body.totalCents));
  assert.ok(body.byCategory.length > 0);
  for (const entry of body.byCategory) {
    assert.equal(entry.totalFormatted, formatMoney(entry.total));
  }
});

test('GET /api/expenses/stats surfaces grouped comma formatting for large amounts', async () => {
  const category = 'Regression Grouping Check';
  const before = await call('GET', '/api/expenses/stats');
  const beforeBody = before.json as {
    totalCents: number;
    byCategory: { category: string; total: number }[];
  };
  const priorCategoryTotal = beforeBody.byCategory.find((c) => c.category === category)?.total ?? 0;

  const created = await call('POST', '/api/expenses', {
    description: 'New office lease',
    amount_cents: 123456789,
    paid_by: 'alice',
    participants: ['alice', 'bob'],
    category,
    spent_on: '2024-06-15',
  });
  assert.equal(created.status, 201);

  const res = await call('GET', '/api/expenses/stats');
  assert.equal(res.status, 200);
  const body = res.json as {
    totalCents: number;
    totalFormatted: string;
    byCategory: { category: string; total: number; totalFormatted: string }[];
  };
  const expectedTotalCents = beforeBody.totalCents + 123456789;
  assert.equal(body.totalCents, expectedTotalCents);
  assert.equal(body.totalFormatted, formatMoney(expectedTotalCents));

  const expectedCategoryTotal = priorCategoryTotal + 123456789;
  const entry = body.byCategory.find((c) => c.category === category);
  assert.deepEqual(entry, {
    category,
    total: expectedCategoryTotal,
    totalFormatted: formatMoney(expectedCategoryTotal),
  });
  assert.ok(entry?.totalFormatted.includes(','), 'expected grouped comma formatting for a large amount');
});

test('GET /api/expenses/balances returns balances that sum to zero', async () => {
  const res = await call('GET', '/api/expenses/balances');
  assert.equal(res.status, 200);
  const body = res.json as {
    balances: { person: string; amountCents: number }[];
    settlements: { from: string; to: string; amountCents: number }[];
  };
  const sum = body.balances.reduce((acc, b) => acc + b.amountCents, 0);
  assert.equal(sum, 0);
  assert.ok(Array.isArray(body.settlements));
});

test('GET /api/expenses/export returns CSV with a header row', async () => {
  const res = await call('GET', '/api/expenses/export');
  assert.equal(res.status, 200);
  assert.ok(typeof res.json === 'string');
  assert.ok((res.json as string).startsWith('id,description,amount_cents'));
});
