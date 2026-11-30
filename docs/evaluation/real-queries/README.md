# Real query photos: how to collect and label them

The simulated benchmark (`python -m image_search.evaluate`) photographs the catalogue's own images, so it
is an upper bound. This set measures what shoppers will see: **real photos**, each labelled with the
catalogue products that count as a good answer. `python -m image_search.evaluate_real` scores OpenCLIP,
FashionCLIP and the website's text search on the same queries (database read-only).

## Where things go

- **Photos are not committed** (privacy, repository size). Keep them outside the project, e.g.
  `C:\Users\<you>\threadkart-audit\real-queries\photos\q001.jpg`.
- **`queries.csv`** sits next to the `photos` folder. Copy `queries.example.csv` to start; the example rows
  are only illustrations, replace them.

## Columns of `queries.csv`

| Column | Meaning |
|---|---|
| `query_id` | Unique id: `q001`, `q002`, ... |
| `file` | Photo file name inside `photos` |
| `split` | `tune` or `test`. Put about **half in each**, chosen before looking at results; thresholds and weights may only be chosen on `tune` |
| `relevant_slugs` | Catalogue product slugs that are a **correct answer**, separated by `;`. Put the exact product first if the photo shows one, then other products that a shopper would genuinely accept (same fabric type, pattern and colour family) |
| `text_description` | What a shopper would type for this photo, written **before** you look at search results (used for the text-search comparison) |
| `notes` | Optional: how the photo was taken |

## What makes a useful set (aim for ~100)

- **Mix of query types**, and say which in `notes`:
  - fabric you photograph yourself (home, market, a garment) that resembles catalogue items;
  - a phone photo of a catalogue picture on another screen or a print-out (an "exact item" test with real
    camera blur, glare and colour shift);
  - photos with a hand, background, folds or poor light.
- **Cover the catalogue:** different categories (sarees, suiting, shirting, kurtis, upholstery ...),
  patterns (solid, checks, stripes, floral, block print ...) and colours.
- **Label honestly:** if nothing in the catalogue is really similar, still list the closest acceptable
  product(s) only if a shopper would accept them; otherwise leave the photo out.
- **Don't reuse catalogue image files** as queries: that is what the simulated benchmark already measures.

## Finding product slugs (read-only)

From the project root, this writes the active catalogue (slug, name, category, material, pattern) to a
UTF-8 CSV you can open in Excel while labelling. `PGOPTIONS` makes the database session read-only, and
`Set-Content -Encoding utf8` matters: in Windows PowerShell 5.1 a plain `>` saves UTF-16, which Excel may
show as a single column.

```powershell
docker exec -e PGOPTIONS="-c default_transaction_read_only=on" threadkart-db psql -U threadkart -d threadkart -c "COPY (SELECT p.slug, p.name, c.name AS category, p.material, p.pattern FROM products p JOIN categories c ON c.id = p.category_id WHERE p.status = 'ACTIVE' ORDER BY c.name, p.slug) TO STDOUT WITH CSV HEADER" | Set-Content -Encoding utf8 "C:\Users\<you>\threadkart-audit\real-queries\catalogue-slugs.csv"
```

Slugs are unique per seller, not across the whole catalogue. Before labelling, check that no slug appears
twice (expect `0`):

```powershell
(Import-Csv "C:\Users\<you>\threadkart-audit\real-queries\catalogue-slugs.csv" | Group-Object slug | Where-Object Count -gt 1).Count
```

When you save `queries.csv` from Excel, choose **CSV UTF-8**.

## Running the comparison

See `docs/SETUP_WINDOWS.md` §10.3.
