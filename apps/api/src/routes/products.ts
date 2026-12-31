import type { FastifyInstance } from 'fastify';
import { listQuerySchema, productCreateSchema, productUpdateSchema } from '@crm/shared';
import { z } from 'zod';
import { q, q1, sql, tx, type Db } from '../db/index.ts';
import { audit, diff } from '../lib/audit.ts';
import type { Ctx } from '../lib/context.ts';
import { badRequest, notFound } from '../lib/errors.ts';
import { exportCsv } from '../lib/exportList.ts';
import { ctxOf } from '../lib/http.ts';
import { likeTerm, qs, runList, type ListSpec } from '../lib/list.ts';
import { requireAdmin, requireAny } from '../lib/permissions.ts';
import { recordFilters } from '../lib/recordFilters.ts';
import { assertRefs, camel, camelAll, insertRow, pickColumns, updateRow } from '../lib/records.ts';
import { recorded } from '../lib/settingsLog.ts';
import { parse } from '../lib/validate.ts';

type IdParams = { Params: { id: string } };
const COLS: Record<string, string> = {
  name: 'name', sku: 'sku', categoryId: 'category_id', description: 'description', unitPrice: 'unit_price', currency: 'currency',
  unit: 'unit', taxRate: 'tax_rate', taxIncluded: 'tax_included', isActive: 'is_active',
};

export type ProductCreateInput = z.output<typeof productCreateSchema>;
export type ProductUpdateInput = z.output<typeof productUpdateSchema>;

export async function createProduct(db: Db, ctx: Ctx, body: ProductCreateInput, extra: Record<string, unknown> = {}): Promise<{ id: number }> {
  requireAny(ctx, 'product', 'create');
  await assertRefs(ctx, [{ table: 'product_categories', ids: [body.categoryId], label: 'Category' }], db);
  const row = await insertRow(db, 'products', {
    ...pickColumns(body, COLS), currency: body.currency ?? ctx.baseCurrency, workspace_id: ctx.workspaceId, created_by: ctx.userId,
  });
  await audit(db, ctx, 'product', row.id as number, 'created', { name: body.name, ...extra });
  return row as { id: number };
}

export async function updateProduct(db: Db, ctx: Ctx, id: number, body: ProductUpdateInput, extra: Record<string, unknown> = {}) {
  requireAny(ctx, 'product', 'edit');
  await assertRefs(ctx, [{ table: 'product_categories', ids: [body.categoryId], label: 'Category' }], db);
  const before = await q1<Record<string, unknown>>(sql`SELECT * FROM products WHERE id = ${id} AND workspace_id = ${ctx.workspaceId} AND deleted_at IS NULL`, db);
  if (!before) throw notFound('Product');
  const values = pickColumns(body, COLS);
  const changes = diff(before, values);
  const row = await updateRow(db, 'products', id, ctx.workspaceId, values);
  if (Object.keys(changes).length) await audit(db, ctx, 'product', id, 'updated', { ...changes, ...extra });
  return row;
}

export async function productRoutes(app: FastifyInstance) {
  app.get('/products', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAny(ctx, 'product', 'view');
    const query = parse(listQuerySchema, req.query);
    const active = qs.str(query.active);
    const spec: ListSpec = {
      select: sql`p.id, p.name, p.sku, p.category_id, p.unit_price, p.currency, p.unit, p.tax_rate, p.tax_included, p.is_active, p.created_at, c.name AS category_name`,
      from: sql`products p LEFT JOIN product_categories c ON c.id = p.category_id`,
      where: [
        sql`p.workspace_id = ${ctx.workspaceId}`, sql`p.deleted_at IS NULL`,
        qs.id(query.categoryId) ? sql`p.category_id = ${qs.id(query.categoryId)}` : null,
        active === 'true' ? sql`p.is_active` : active === 'false' ? sql`NOT p.is_active` : null,
        await recordFilters(ctx, 'product', 'p', query.filter),
      ],
      search: (t) => sql`(p.name ILIKE ${likeTerm(t)} OR p.sku ILIKE ${likeTerm(t)})`,
      sorts: { name: 'lower(p.name)', unitPrice: 'p.unit_price', sku: 'lower(p.sku)', createdAt: 'p.created_at', category: 'lower(c.name)' },
      defaultSort: 'name',
    };
    if (query.format === 'csv') {
      // Named as the import knows them, so a price list can be exported, changed in a spreadsheet and imported again.
      return exportCsv(reply, ctx, 'product', { ...spec, select: sql`${spec.select}, p.description, p.updated_at` }, query, 'p', [['ID', 'id'], ['Product name', 'name'], ['SKU', 'sku'],
        ['Category', 'category_name'], ['Price', 'unit_price'], ['Currency', 'currency'], ['Unit', 'unit'], ['Tax %', 'tax_rate'], ['Tax included', 'tax_included'],
        ['Active', 'is_active'], ['Description', 'description'], ['Created', 'created_at'], ['Updated', 'updated_at']], 'products');
    }
    const r = await runList(spec, query);
    return { ...r, data: camelAll(r.data as Record<string, unknown>[]) };
  });

  app.get<IdParams>('/products/:id', async (req) => {
    const ctx = ctxOf(req);
    requireAny(ctx, 'product', 'view');
    const row = await q1(sql`SELECT p.*, c.name AS category_name FROM products p LEFT JOIN product_categories c ON c.id = p.category_id
      WHERE p.id = ${Number(req.params.id)} AND p.workspace_id = ${ctx.workspaceId} AND p.deleted_at IS NULL`);
    if (!row) throw notFound('Product');
    const usage = await q1(sql`SELECT count(DISTINCT li.parent_id)::int AS deals, coalesce(sum(li.quantity),0)::text AS quantity,
      coalesce(sum(li.line_total) FILTER (WHERE d.status = 'won'),0)::text AS won_revenue
      FROM line_items li JOIN deals d ON d.id = li.parent_id AND li.parent_type = 'deal' AND d.deleted_at IS NULL WHERE li.product_id = ${Number(req.params.id)}`);
    return { ...camel(row), usage: camel(usage) };
  });

  app.post('/products', async (req, reply) => {
    const ctx = ctxOf(req);
    const body = parse(productCreateSchema, req.body);
    const created = await tx((db) => createProduct(db, ctx, body));
    return reply.code(201).send(camel(await q1(sql`SELECT * FROM products WHERE id = ${created.id}`)));
  });

  app.patch<IdParams>('/products/:id', async (req) => {
    const ctx = ctxOf(req);
    const body = parse(productUpdateSchema, req.body);
    return camel(await tx((db) => updateProduct(db, ctx, Number(req.params.id), body)));
  });

  // Categories (admin)
  const catSchema = z.object({ name: z.string().trim().min(1, 'Required').max(80) });
  const assertNewCategory = async (workspaceId: number, name: string, but = 0) => {
    if (!(await q1(sql`SELECT 1 FROM product_categories WHERE workspace_id = ${workspaceId} AND lower(name) = lower(${name}) AND id <> ${but}`))) return;
    const message = 'There is already a category with this name';
    throw badRequest(message, { name: message });
  };
  app.post('/product-categories', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(catSchema, req.body);
    await assertNewCategory(ctx.workspaceId, body.name);
    const row = await recorded(ctx, 'product_category', (made: { id: number } | undefined) => made!.id, (db) => q1<{ id: number }>(sql`INSERT INTO product_categories (workspace_id, name, sort)
      VALUES (${ctx.workspaceId}, ${body.name}, (SELECT coalesce(max(sort),0)+1 FROM product_categories WHERE workspace_id = ${ctx.workspaceId})) RETURNING *`, db));
    return reply.code(201).send(camel(row));
  });
  app.patch<IdParams>('/product-categories/:id', async (req) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    const body = parse(catSchema, req.body);
    await assertNewCategory(ctx.workspaceId, body.name, Number(req.params.id));
    const row = await recorded(ctx, 'product_category', Number(req.params.id), (db) => q1(sql`UPDATE product_categories SET name = ${body.name} WHERE id = ${Number(req.params.id)} AND workspace_id = ${ctx.workspaceId} RETURNING *`, db));
    if (!row) throw notFound('Category');
    return camel(row);
  });
  app.delete<IdParams>('/product-categories/:id', async (req, reply) => {
    const ctx = ctxOf(req);
    requireAdmin(ctx);
    await recorded(ctx, 'product_category', Number(req.params.id), (db) => q(sql`DELETE FROM product_categories WHERE id = ${Number(req.params.id)} AND workspace_id = ${ctx.workspaceId}`, db));
    return reply.code(204).send();
  });
}
