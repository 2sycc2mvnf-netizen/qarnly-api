const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Content-Type": "application/json; charset=utf-8"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: CORS });
}

function clampLimit(value, fallback = 20, max = 50) {
  const n = Number.parseInt(value || "", 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), max) : fallback;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (request.method !== "GET") {
      return json({ error: "Method not allowed" }, 405);
    }
    if (!env.DB) {
      return json({ error: "Database binding DB is missing" }, 500);
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (path === "/" || path === "/api/health") {
        const result = await env.DB.prepare("SELECT 1 AS ok").first();
        return json({ ok: result?.ok === 1, service: "qarnly-api", database: "connected" });
      }

      if (path === "/api/categories") {
        const { results } = await env.DB.prepare(
          "SELECT id, name_ar, slug FROM categories ORDER BY id"
        ).all();
        return json({ results });
      }

      if (path === "/api/brands") {
        const { results } = await env.DB.prepare(
          "SELECT id, name FROM brands ORDER BY name"
        ).all();
        return json({ results });
      }

      if (path === "/api/stores") {
        const { results } = await env.DB.prepare(
          "SELECT id, name, website FROM stores ORDER BY name"
        ).all();
        return json({ results });
      }

      if (path === "/api/products") {
        const q = (url.searchParams.get("q") || "").trim().slice(0, 120);
        const categoryId = Number.parseInt(url.searchParams.get("category_id") || "", 10);
        const brandId = Number.parseInt(url.searchParams.get("brand_id") || "", 10);
        const limit = clampLimit(url.searchParams.get("limit"));
        const sort = url.searchParams.get("sort") || "price_asc";

        let sql = `
          SELECT DISTINCT
            p.id, p.name_ar, p.name_en, p.model, p.description, p.image_url,
            p.category_id, c.name_ar AS category_name,
            p.brand_id, b.name AS brand_name,
            (SELECT MIN(o.price) FROM offers o WHERE o.product_id = p.id) AS min_price,
            (SELECT COUNT(*) FROM offers o WHERE o.product_id = p.id) AS offers_count
          FROM products p
          LEFT JOIN categories c ON c.id = p.category_id
          LEFT JOIN brands b ON b.id = p.brand_id
        `;
        const where = [];
        const bindings = [];

        if (q) {
          where.push(`(
            p.name_ar LIKE ? OR p.name_en LIKE ? OR p.model LIKE ?
            OR EXISTS (
              SELECT 1 FROM product_aliases pa
              WHERE pa.product_id = p.id AND pa.alias LIKE ?
            )
          )`);
          const term = `%${q}%`;
          bindings.push(term, term, term, term);
        }
        if (Number.isInteger(categoryId) && categoryId > 0) {
          where.push("p.category_id = ?");
          bindings.push(categoryId);
        }
        if (Number.isInteger(brandId) && brandId > 0) {
          where.push("p.brand_id = ?");
          bindings.push(brandId);
        }
        if (where.length) sql += " WHERE " + where.join(" AND ");
        const orderBy = sort === "newest" ? "p.id DESC" : sort === "price_desc" ? "(min_price IS NULL) ASC, min_price DESC, p.id DESC" : "(min_price IS NULL) ASC, min_price ASC, p.id DESC";
        sql += ` ORDER BY ${orderBy} LIMIT ?`;
        bindings.push(limit);

        const { results } = await env.DB.prepare(sql).bind(...bindings).all();
        return json({ query: q, count: results.length, results });
      }

      const productMatch = path.match(/^\/api\/products\/(\d+)$/);
      if (productMatch) {
        const id = Number(productMatch[1]);
        const product = await env.DB.prepare(`
          SELECT
            p.id, p.name_ar, p.name_en, p.model, p.description, p.image_url,
            p.category_id, c.name_ar AS category_name,
            p.brand_id, b.name AS brand_name, p.created_at
          FROM products p
          LEFT JOIN categories c ON c.id = p.category_id
          LEFT JOIN brands b ON b.id = p.brand_id
          WHERE p.id = ?
        `).bind(id).first();

        if (!product) return json({ error: "Product not found" }, 404);

        const [specs, images, offers, aliases] = await Promise.all([
          env.DB.prepare(
            "SELECT spec_name, spec_value FROM product_specs WHERE product_id = ? ORDER BY id"
          ).bind(id).all(),
          env.DB.prepare(
            "SELECT image_url, is_primary FROM product_images WHERE product_id = ? ORDER BY is_primary DESC, id"
          ).bind(id).all(),
          env.DB.prepare(`
            SELECT o.id, o.price, o.currency, o.product_url, o.updated_at,
                   s.id AS store_id, s.name AS store_name, s.website AS store_website
            FROM offers o
            LEFT JOIN stores s ON s.id = o.store_id
            WHERE o.product_id = ?
            ORDER BY o.price ASC
          `).bind(id).all(),
          env.DB.prepare(
            "SELECT alias FROM product_aliases WHERE product_id = ? ORDER BY id"
          ).bind(id).all()
        ]);

        return json({
          product,
          specs: specs.results,
          images: images.results,
          offers: offers.results,
          aliases: aliases.results.map(row => row.alias)
        });
      }

      return json({ error: "Not found", available: [
        "/api/health", "/api/categories", "/api/brands", "/api/stores",
        "/api/products?q=iphone", "/api/products/1"
      ] }, 404);
    } catch (error) {
      return json({
        error: "Database request failed",
        detail: error instanceof Error ? error.message : String(error)
      }, 500);
    }
  }
};
