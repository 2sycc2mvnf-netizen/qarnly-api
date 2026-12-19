const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Content-Type": "application/json; charset=utf-8"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: CORS });
}


function iphoneVariantKey(value) {
  const s = String(value || "").toLowerCase()
    .replace(/[آأإٱ]/g, "ا")
    .replace(/\s+/g, " ")
    .replace(/جيجابايت|جيجا بايت|جيجا/g, "gb")
    .replace(/تيرابايت|تيرا بايت|تيرا/g, "tb");
  if (!/(iphone|ايفون)/.test(s) || !/(17|18)/.test(s) || !/pro|برو/.test(s)) return null;
  const generation = (s.match(/(17|18)/) || [])[1];
  const isMax = /promax|pro max|برو ماكس/.test(s);
  const cap = s.match(/(256|512|1|2)\s*(gb|tb)/);
  if (!cap) return null;
  const capacity = cap[1] + cap[2];
  let color = null;
  if (/burgundy|عنابي/.test(s)) color = "burgundy";
  else if (/glacier|جليدي/.test(s)) color = "glacier";
  else if (/silver|فضي/.test(s)) color = "silver";
  else if (/black|اسود/.test(s)) color = "black";
  else if (/cosmic orange|orange|برتقالي|اورنج/.test(s)) color = "orange";
  else if (/deep blue|blue|ازرق|أزرق/.test(s)) color = "blue";
  if (!color) return null;
  return [generation, "pro", isMax ? "max" : "regular", capacity, color].join("|");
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
    if (!env.DB) {
      return json({ error: "Database binding DB is missing" }, 500);
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {

      // Safe configuration check: reports presence only, never exposes the secret value.
      if (request.method === "GET" && path === "/api/admin/status") {
        return json({ admin_token_configured: Boolean(env.ADMIN_TOKEN) });
      }

      const adminPath = path.startsWith("/api/admin/");
      if (adminPath) {
        const token = request.headers.get("Authorization") || "";
        if (!env.ADMIN_TOKEN || token !== "Bearer " + env.ADMIN_TOKEN) {
          return json({ error: "Unauthorized" }, 401);
        }
        if (request.method === "POST" && path === "/api/admin/cleanup-initial-test") {
          const test = await env.DB.prepare("SELECT id FROM products WHERE id = 1 AND name_ar = ? LIMIT 1").bind("آيفون 17 برو ماكس").first();
          if (!test) return json({ error: "لم يتم العثور على المنتج التجريبي المحدد." }, 404);
          await env.DB.prepare("DELETE FROM offers WHERE product_id = ?").bind(test.id).run();
          await env.DB.prepare("DELETE FROM product_specs WHERE product_id = ?").bind(test.id).run();
          await env.DB.prepare("DELETE FROM product_images WHERE product_id = ?").bind(test.id).run();
          await env.DB.prepare("DELETE FROM product_aliases WHERE product_id = ?").bind(test.id).run();
          await env.DB.prepare("DELETE FROM products WHERE id = ?").bind(test.id).run();
          const amazon = await env.DB.prepare("SELECT id FROM stores WHERE name = ? LIMIT 1").bind("Amazon").first();
          if (amazon) {
            const linked = await env.DB.prepare("SELECT id FROM offers WHERE store_id = ? LIMIT 1").bind(amazon.id).first();
            if (!linked) await env.DB.prepare("DELETE FROM stores WHERE id = ?").bind(amazon.id).run();
          }
          return json({ ok: true, product_removed: true });
        }
        if (request.method === "GET" && path === "/api/admin/summary") {
          const [products, stores, offers] = await Promise.all([
            env.DB.prepare("SELECT COUNT(*) AS total FROM products").first(),
            env.DB.prepare("SELECT COUNT(*) AS total FROM stores").first(),
            env.DB.prepare("SELECT COUNT(*) AS total FROM offers").first()
          ]);
          return json({ products: products.total, stores: stores.total, offers: offers.total });
        }
        if (request.method === "POST") {
          const body = await request.json();
          if (path === "/api/admin/products") {
            const nameAr = String(body.name_ar || "").trim();
            if (!nameAr || !Number.isInteger(Number(body.category_id))) return json({ error: "Arabic name and category are required" }, 400);
            const result = await env.DB.prepare(
              "INSERT INTO products (name_ar, name_en, model, description, image_url, category_id, brand_id) VALUES (?, ?, ?, ?, ?, ?, ?)"
            ).bind(nameAr, String(body.name_en || ""), String(body.model || ""), String(body.description || ""), String(body.image_url || ""), Number(body.category_id), body.brand_id ? Number(body.brand_id) : null).run();
            return json({ ok: true, id: result.meta.last_row_id }, 201);
          }
          if (path === "/api/admin/stores") {
            const name = String(body.name || "").trim();
            if (!name) return json({ error: "Store name is required" }, 400);
            const result = await env.DB.prepare(
              "INSERT INTO stores (name, website) VALUES (?, ?)"
            ).bind(name, String(body.website || "")).run();
            return json({ ok: true, id: result.meta.last_row_id }, 201);
          }
          if (path === "/api/admin/offers") {
            const productId = Number(body.product_id), storeId = Number(body.store_id), price = Number(body.price);
            if (!Number.isInteger(productId) || !Number.isInteger(storeId) || !Number.isFinite(price) || price <= 0 || !String(body.product_url || "").startsWith("https://")) {
              return json({ error: "Valid product, store, positive price and https product URL are required" }, 400);
            }
            const result = await env.DB.prepare(
              "INSERT INTO offers (product_id, store_id, price, currency, product_url, updated_at) VALUES (?, ?, ?, 'SAR', ?, CURRENT_TIMESTAMP)"
            ).bind(productId, storeId, price, String(body.product_url)).run();
            return json({ ok: true, id: result.meta.last_row_id }, 201);
          }
          if (path === "/api/admin/import") {
            const rows = Array.isArray(body.rows) ? body.rows : [];
            if (!rows.length || rows.length > 500) return json({ error: "Upload between 1 and 500 CSV rows per batch" }, 400);
            let productsAdded = 0, storesAdded = 0, offersAdded = 0, offersUpdated = 0, imagesUpdated = 0;
            const errors = [];
            for (let i = 0; i < rows.length; i++) {
              const row = rows[i] || {};
              const nameAr = String(row.name_ar || "").trim();
              const categoryIdInput = Number(row.category_id);
              let category = null;
              if (Number.isInteger(categoryIdInput) && categoryIdInput > 0) {
                category = await env.DB.prepare("SELECT id FROM categories WHERE id = ?").bind(categoryIdInput).first();
              } else {
                const categoryName = String(row.category_name_ar || "").trim();
                const categorySlug = String(row.category_slug || "").trim();
                if (categorySlug) category = await env.DB.prepare("SELECT id FROM categories WHERE slug = ?").bind(categorySlug).first();
                if (!category && categoryName) category = await env.DB.prepare("SELECT id FROM categories WHERE name_ar = ?").bind(categoryName).first();
              }
              if (!nameAr || !category) {
                errors.push({ row: i + 2, error: "اسم المنتج والقسم الصحيح (category_id أو category_name_ar أو category_slug) مطلوبان" });
                continue;
              }
              const model = String(row.model || "").trim();
              let brandId = row.brand_id ? Number(row.brand_id) : null;
              if (!brandId && String(row.brand_name || "").trim()) {
                const brand = await env.DB.prepare("SELECT id FROM brands WHERE name = ? LIMIT 1").bind(String(row.brand_name).trim()).first();
                if (brand) brandId = brand.id;
              }
              let product = model ? await env.DB.prepare("SELECT id FROM products WHERE model = ? LIMIT 1").bind(model).first() : null;
              if (!product) product = await env.DB.prepare("SELECT id FROM products WHERE name_ar = ? LIMIT 1").bind(nameAr).first();

              let productId;
              if (product) {
                productId = product.id;
                const imageUrl = String(row.image_url || "").trim();
                if (imageUrl && /^https:\/\//i.test(imageUrl)) {
                  if (product.matchedIds && product.matchedIds.length > 1) {
                    for (const matchedId of product.matchedIds) {
                      await env.DB.prepare("UPDATE products SET image_url = ? WHERE id = ?").bind(imageUrl, matchedId).run();
                      imagesUpdated++;
                    }
                  } else {
                    await env.DB.prepare("UPDATE products SET image_url = ? WHERE id = ?").bind(imageUrl, productId).run();
                    imagesUpdated++;
                  }
                }
              } else if (String(row.update_existing_only || "").toLowerCase() === "true") {
                errors.push({ row: i + 2, error: "لم يتم العثور على منتج مطابق؛ تم تخطي الصف لمنع إنشاء منتج مكرر." });
                continue;
              } else {
                const inserted = await env.DB.prepare(
                  "INSERT INTO products (name_ar, name_en, model, description, image_url, category_id, brand_id) VALUES (?, ?, ?, ?, ?, ?, ?)"
                ).bind(nameAr, String(row.name_en || ""), model, String(row.description || ""), String(row.image_url || ""), category.id, brandId).run();
                productId = inserted.meta.last_row_id;
                productsAdded++;
              }
              // Save structured variant attributes such as color, capacity, size, connectivity and region.
              for (const [key, rawValue] of Object.entries(row)) {
                if (!key.startsWith("spec_") || rawValue == null || String(rawValue).trim() === "") continue;
                const specName = key.slice(5).trim();
                const specValue = String(rawValue).trim();
                if (!specName) continue;
                const oldSpec = await env.DB.prepare("SELECT id FROM product_specs WHERE product_id = ? AND spec_name = ? LIMIT 1").bind(productId, specName).first();
                if (oldSpec) {
                  await env.DB.prepare("UPDATE product_specs SET spec_value = ? WHERE id = ?").bind(specValue, oldSpec.id).run();
                } else {
                  await env.DB.prepare("INSERT INTO product_specs (product_id, spec_name, spec_value) VALUES (?, ?, ?)").bind(productId, specName, specValue).run();
                }
              }
              // Save optional verified gallery images without copying images across variants.
              const imageCandidates = [
                { url: String(row.image_url || "").trim(), primary: 1 },
                { url: String(row.image_url_2 || "").trim(), primary: 0 },
                { url: String(row.image_url_3 || "").trim(), primary: 0 },
                { url: String(row.image_url_4 || "").trim(), primary: 0 }
              ].filter(x => /^https:\/\//i.test(x.url));
              for (const candidate of imageCandidates) {
                const existingImage = await env.DB.prepare("SELECT id FROM product_images WHERE product_id = ? AND image_url = ? LIMIT 1").bind(productId, candidate.url).first();
                if (!existingImage) await env.DB.prepare("INSERT INTO product_images (product_id, image_url, is_primary) VALUES (?, ?, ?)").bind(productId, candidate.url, candidate.primary).run();
              }

              const storeName = String(row.store_name || "").trim();
              const price = row.price === "" || row.price == null ? null : Number(row.price);
              const productUrl = String(row.product_url || "").trim();
              if (!storeName && price == null && !productUrl) continue;
              if (!storeName || !Number.isFinite(price) || price <= 0 || !/^https:\/\//i.test(productUrl)) {
                errors.push({ row: i + 2, error: "بيانات العرض غير مكتملة: اسم المتجر وسعر موجب ورابط HTTPS مطلوبة" });
                continue;
              }
              let store = await env.DB.prepare("SELECT id FROM stores WHERE name = ? LIMIT 1").bind(storeName).first();
              let storeId;
              if (store) storeId = store.id;
              else {
                const insertedStore = await env.DB.prepare("INSERT INTO stores (name, website) VALUES (?, ?)").bind(storeName, String(row.store_website || "")).run();
                storeId = insertedStore.meta.last_row_id;
                storesAdded++;
              }
              const existingOffer = await env.DB.prepare("SELECT id FROM offers WHERE product_id = ? AND store_id = ? LIMIT 1").bind(productId, storeId).first();
              if (existingOffer) {
                await env.DB.prepare("UPDATE offers SET price = ?, product_url = ?, currency = 'SAR', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(price, productUrl, existingOffer.id).run();
                offersUpdated++;
              } else {
                await env.DB.prepare("INSERT INTO offers (product_id, store_id, price, currency, product_url, updated_at) VALUES (?, ?, ?, 'SAR', ?, CURRENT_TIMESTAMP)").bind(productId, storeId, price, productUrl).run();
                offersAdded++;
              }
            }
            return json({ ok: true, rows_received: rows.length, products_added: productsAdded, stores_added: storesAdded, offers_added: offersAdded, offers_updated: offersUpdated, images_updated: imagesUpdated, errors });
          }
        }
        return json({ error: "Not found" }, 404);
      }
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);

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
            REPLACE(REPLACE(REPLACE(REPLACE(p.name_ar, 'آ', 'ا'), 'أ', 'ا'), 'إ', 'ا'), 'ٱ', 'ا') LIKE ?
            OR p.name_en LIKE ? OR p.model LIKE ?
            OR EXISTS (
              SELECT 1 FROM product_aliases pa
              WHERE pa.product_id = p.id AND pa.alias LIKE ?
            )
          )`);
          const normalizedQ = q.replace(/[آأإٱ]/g, String.fromCharCode(1575));
          const term = `%${normalizedQ}%`;
          bindings.push(term, `%${q}%`, `%${q}%`, `%${normalizedQ}%`);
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
