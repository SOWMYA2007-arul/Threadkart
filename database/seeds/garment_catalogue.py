"""Ready-made garments for the sample catalogue (sarees, lehengas, suits, kurtis, western wear,
men's kurtas, T-shirts and nightwear), generated deterministically with their own random stream
so the fabric products (and the evaluation labels that refer to them) never change.

All sellers are fictional. Prices, stock and sizes are plausible demo values, not market data.
"""
from __future__ import annotations

import random
import re

G_RNG = random.Random(20261121)

GARMENT_CATEGORIES = [
    ("womens-ethnic", "Women's Ethnic Wear", None, "Ready-to-wear sarees, lehenga cholis, suits, kurtis, blouses and dupattas."),
    ("sarees", "Sarees", "womens-ethnic", None),
    ("lehenga-cholis", "Lehenga Cholis", "womens-ethnic", None),
    ("salwar-suits", "Salwar & Churidar Suits", "womens-ethnic", None),
    ("anarkali-suits", "Anarkali Suits", "womens-ethnic", None),
    ("kurtis", "Kurtis & Kurtas", "womens-ethnic", None),
    ("blouses", "Saree Blouses & Cholis", "womens-ethnic", None),
    ("dupattas", "Dupattas & Stoles", "womens-ethnic", None),
    ("womens-western", "Women's Western Wear", None, "Dresses, tops, crop tops and co-ord sets."),
    ("dresses", "Dresses", "womens-western", None),
    ("tops", "Tops & Crop Tops", "womens-western", None),
    ("co-ord-sets", "Co-ord Sets", "womens-western", None),
    ("mens-wear", "Men's Wear", None, "Kurta pyjama sets and everyday T-shirts."),
    ("mens-kurtas", "Kurta Pyjama Sets", "mens-wear", None),
    ("tshirts", "T-Shirts", "mens-wear", None),
    ("nightwear", "Nightwear", None, "Cotton nighties, night gowns and pyjama sets."),
    ("nighties", "Nighties & Night Gowns", "nightwear", None),
    ("night-suits", "Night Suits", "nightwear", None),
]

GARMENT_SELLERS = [
    ("rangoli", "Rangoli Ethnic Wear", "MANUFACTURER", "Jaipur, Rajasthan", "Kurtis, churidar and Anarkali suits stitched in our Sanganer unit from block-printed cottons."),
    ("vivah", "Shubh Vivah Bridal House", "RETAILER", "Chandni Chowk, Delhi", "Bridal and festive lehengas, Mastani-style Anarkalis and heavy silk sarees."),
    ("tant", "Kolkata Tant Ghar", "WEAVER", "Shantipur, West Bengal", "Handwoven Bengal tant and cotton sarees from a family of weavers."),
    ("ikat", "Pochampally Ikat Cooperative", "WEAVER", "Pochampally, Telangana", "Tie-and-dye ikat sarees and dupattas woven by a weavers' cooperative."),
    ("coastal", "Coastal Threads Fashion", "RETAILER", "Bandra, Mumbai", "Easy western wear: midi dresses, crop tops and co-ord sets."),
    ("knit", "Tiruppur Knit Works", "MANUFACTURER", "Tiruppur, Tamil Nadu", "Combed-cotton T-shirts for retail and bulk orders, from our own knitting unit."),
    ("nidra", "Nidra Nightwear", "MANUFACTURER", "Ludhiana, Punjab", "Soft cotton nighties, night gowns and pyjama sets."),
    ("silkhouse", "Mysuru Silk Emporium", "RETAILER", "Mysuru, Karnataka", "Silk sarees, readymade blouses and festive dupattas."),
]

COLOUR = {  # name -> (hex, family)
    "Ivory": ("#F4EFE3", "WHITE"), "Off White": ("#ECE6D8", "WHITE"), "Pure White": ("#FAFAF7", "WHITE"), "Beige": ("#D8C7A6", "BEIGE"),
    "Mustard": ("#D4A017", "YELLOW"), "Turmeric": ("#E0A526", "YELLOW"), "Lemon": ("#E9DA6F", "YELLOW"), "Rust": ("#B7472A", "ORANGE"),
    "Saffron": ("#F08A24", "ORANGE"), "Peach": ("#F4B79A", "ORANGE"), "Coral": ("#E8705F", "PINK"), "Rani Pink": ("#D1246E", "PINK"),
    "Blush": ("#EDBFC4", "PINK"), "Maroon": ("#6E1F2A", "RED"), "Crimson": ("#B0182B", "RED"), "Sindoor Red": ("#C8102E", "RED"),
    "Bottle Green": ("#1F5135", "GREEN"), "Mint": ("#A8D5BA", "GREEN"), "Olive": ("#6B7A3A", "GREEN"), "Parrot Green": ("#5DAE3B", "GREEN"),
    "Peacock Blue": ("#0F6E83", "BLUE"), "Navy": ("#1F2A5A", "BLUE"), "Indigo": ("#2E3A87", "BLUE"), "Sky Blue": ("#8CC4E8", "BLUE"),
    "Powder Blue": ("#B7CCE0", "BLUE"), "Lavender": ("#B9A6D6", "PURPLE"), "Wine": ("#5B1A3A", "PURPLE"), "Purple": ("#5E2E86", "PURPLE"),
    "Chocolate": ("#4E3326", "BROWN"), "Charcoal": ("#36383C", "GREY"), "Ash Grey": ("#A3A6A8", "GREY"), "Black": ("#151515", "BLACK"),
    "Heather Grey": ("#9C9EA3", "GREY"), "Antique Gold": ("#B8913B", "GOLD"), "Teal": ("#167C80", "BLUE"), "Magenta": ("#A3195B", "PINK"), "Emerald": ("#0B6E4F", "GREEN"),
}

WOMEN_SIZES = ["XS", "S", "M", "L", "XL", "XXL"]
UNISEX_SIZES = ["S", "M", "L", "XL", "XXL"]
BLOUSE_SIZES = ["34", "36", "38", "40", "42"]
NIGHTY_SIZES = ["M", "L", "XL", "XXL"]
MOTIF_PATTERN = {"solid": "SOLID", "floral": "FLORAL", "ditsy": "FLORAL", "paisley": "PAISLEY", "block": "ETHNIC", "bandhani": "ETHNIC",
                 "leheriya": "ETHNIC", "ikat": "GEOMETRIC", "kalamkari": "ETHNIC", "zari_buti": "ETHNIC", "brocade": "ETHNIC",
                 "temple": "ETHNIC", "chikankari": "EMBROIDERED", "stripes": "STRIPES", "checks": "CHECKS", "polka": "POLKA",
                 "geometric": "GEOMETRIC", "abstract": "ABSTRACT"}

CARE = {
    "silk": "Dry clean only. Store wrapped in muslin away from direct sunlight. Iron on silk setting with a pressing cloth.",
    "cotton": "Machine wash cold, gentle cycle, with similar colours. Dry in shade. Warm iron on the reverse.",
    "synthetic": "Hand wash cold or gentle cycle. Do not wring. Dry flat in shade. Low iron.",
    "embellished": "Dry clean only. Store flat, folded in muslin, so the zari and embroidery don't crush.",
    "knit": "Machine wash cold inside out. Tumble dry low or line dry. Do not iron on prints.",
}
SHIP = "Dispatched in 1–3 business days, folded in a reusable cotton bag. Easy 7-day size exchange on unworn items."

# Each template: names are full product names; `scene` picks the renderer; `kinds` are print motifs.
GT: list[dict] = []


def g(**kw):
    GT.append(kw)


# ---------------------------------------------------------------- sarees (ready to drape, blouse piece included)
g(cat="sarees", sellers=["silkhouse", "vivah"], scene="saree", unit="PIECE", sizes=None,
  names=["Banarasi Katan Silk Saree", "Mysore Crepe Silk Saree", "Banarasi Brocade Wedding Saree"],
  kinds=["zari_buti", "brocade"], border=["zari", "temple"], sheen=0.32, material="SILK", fibres=[("Silk", 100)], weave="JACQUARD",
  gsm=(80, 120), price=(3499, 14999), colours=["Crimson", "Maroon", "Rani Pink", "Peacock Blue", "Bottle Green", "Purple", "Mustard", "Wine"],
  usage=["SAREE"], occasion=["BRIDAL", "FESTIVE"], care="silk", texture="Lustrous silk with woven zari", pack="5.5 m saree + 0.8 m blouse piece",
  desc="{name} in {colour}: pure silk with zari woven through the body and a rich {border} border. 5.5 m with a 0.8 m unstitched blouse piece. "
       "A saree for weddings, pujas and receptions.")
g(cat="sarees", sellers=["tant"], scene="saree", unit="PIECE", sizes=None, handloom=True,
  names=["Bengal Handloom Tant Saree", "Shantipuri Cotton Saree", "Dhaniakhali Cotton Saree"],
  kinds=["solid", "stripes", "checks"], border=["printed", "temple"], sheen=0.0, material="COTTON", fibres=[("Cotton", 100)], weave="PLAIN",
  gsm=(60, 80), price=(899, 2499), colours=["Ivory", "Off White", "Mustard", "Rust", "Sky Blue", "Rani Pink", "Parrot Green", "Lemon"],
  usage=["SAREE"], occasion=["CASUAL", "FESTIVE"], care="cotton", texture="Crisp, airy handloom cotton", pack="5.5 m saree + 0.8 m blouse piece",
  desc="{name} in {colour}, handwoven on a pit loom: light, crisp cotton with a woven {border} border. Comes with a 0.8 m blouse piece. "
       "Small irregularities in the weave are a mark of the handloom. Starch lightly for that classic tant crispness.")
g(cat="sarees", sellers=["ikat"], scene="saree", unit="PIECE", sizes=None, handloom=True,
  names=["Pochampally Ikat Silk Saree", "Ikat Cotton Saree"],
  kinds=["ikat"], border=["printed", "zari"], sheen=0.18, material="SILK", fibres=[("Silk", 100)], weave="PLAIN",
  gsm=(70, 95), price=(2999, 9999), colours=["Indigo", "Maroon", "Teal", "Mustard", "Black", "Rani Pink"],
  usage=["SAREE"], occasion=["FESTIVE", "FORMAL"], care="silk", texture="Soft handwoven ikat with feathered motifs", pack="5.5 m saree + 0.8 m blouse piece",
  desc="{name} in {colour}: the yarn is tie-dyed before weaving, so every diamond has the soft, feathered edge ikat is loved for. "
       "Handwoven, 5.5 m with a 0.8 m blouse piece.")
g(cat="sarees", sellers=["silkhouse", "vivah"], scene="saree", unit="PIECE", sizes=None,
  names=["Leheriya Georgette Saree", "Floral Print Chiffon Saree", "Bandhani Georgette Saree"],
  kinds=["leheriya", "floral", "bandhani"], border=["gota", "printed"], sheen=0.08, material="POLYESTER", fibres=[("Polyester", 100)], weave="PLAIN",
  gsm=(40, 60), price=(1199, 3299), colours=["Rani Pink", "Saffron", "Parrot Green", "Turmeric", "Coral", "Lavender", "Peacock Blue"],
  usage=["SAREE"], occasion=["PARTY", "FESTIVE"], care="synthetic", texture="Fluid, lightweight drape", pack="5.5 m saree + 0.8 m blouse piece",
  desc="{name} in {colour}: featherlight, easy to drape and pleat, with a {border} border. Comes with a 0.8 m blouse piece. Great for sangeet and haldi.")

# ---------------------------------------------------------------- lehenga cholis
g(cat="lehenga-cholis", sellers=["vivah"], scene="lehenga", unit="SET", sizes=["S", "M", "L", "XL"],
  names=["Bridal Silk Lehenga Choli", "Gota Patti Lehenga Choli", "Banarasi Brocade Lehenga Set", "Floral Organza Lehenga Choli"],
  kinds=["brocade", "zari_buti", "floral", "paisley"], border=["gota", "zari"], sheen=0.25, material="SILK", fibres=[("Silk", 100)], weave="JACQUARD",
  gsm=(90, 140), price=(4999, 24999), colours=["Crimson", "Rani Pink", "Maroon", "Peacock Blue", "Emerald", "Magenta", "Mustard"],
  usage=["LEHENGA"], occasion=["BRIDAL", "FESTIVE"], care="embellished", texture="Structured, heavily embellished",
  pack="Lehenga (semi-stitched, waist up to 42\") + choli + dupatta",
  desc="{name} in {colour}: a flared, can-can lined lehenga with a {border} hem, a matching choli and a sheer net dupatta. "
       "The lehenga is semi-stitched (waist adjustable up to 42\"); choose your choli size.")
g(cat="lehenga-cholis", sellers=["rangoli"], scene="lehenga", unit="SET", sizes=["S", "M", "L", "XL"],
  names=["Navratri Bandhani Chaniya Choli", "Cotton Block Print Lehenga Set", "Mirror Work Chaniya Choli"],
  kinds=["bandhani", "block", "paisley"], border=["printed", "gota"], sheen=0.0, material="COTTON", fibres=[("Cotton", 100)], weave="PLAIN",
  gsm=(80, 120), price=(1799, 4499), colours=["Rani Pink", "Parrot Green", "Saffron", "Turmeric", "Indigo", "Sindoor Red"],
  usage=["LEHENGA"], occasion=["FESTIVE"], care="cotton", texture="Light, twirl-friendly cotton",
  pack="Chaniya (8 m flare) + choli + dupatta",
  desc="{name} in {colour}: an 8 m flare that twirls beautifully for garba nights, with a {border} hem, a matching choli and dupatta.")

# ---------------------------------------------------------------- salwar & churidar suits
g(cat="salwar-suits", sellers=["rangoli"], scene="kurta_set", scene_kw=dict(bottom="churidar", dupatta=True), unit="SET", sizes=WOMEN_SIZES[1:],
  names=["Cotton Churidar Kurta Set with Dupatta", "Block Print Churidar Suit", "Chanderi Churidar Kurta Set"],
  kinds=["block", "floral", "paisley", "kalamkari"], material="COTTON", fibres=[("Cotton", 100)], weave="PLAIN", gsm=(90, 120),
  price=(1299, 3499), colours=["Peach", "Mint", "Powder Blue", "Lemon", "Rani Pink", "Indigo", "Ivory"],
  usage=["SALWAR_SUIT", "KURTA"], occasion=["CASUAL", "FESTIVE"], care="cotton", texture="Soft, breathable cotton",
  pack="Kurta + churidar + dupatta",
  desc="{name} in {colour}: a knee-length straight kurta with a yoke detail, a fitted churidar with ankle gathers, and a contrast dupatta. "
       "Fully stitched and ready to wear.")
g(cat="salwar-suits", sellers=["rangoli", "silkhouse"], scene="kurta_set", scene_kw=dict(bottom="salwar", dupatta=True, flare=24), unit="SET", sizes=WOMEN_SIZES[1:],
  names=["Patiala Salwar Suit", "Chikankari Salwar Suit", "Palazzo Kurta Set with Dupatta"],
  kinds=["chikankari", "solid", "ditsy", "bandhani"], material="COTTON", fibres=[("Cotton", 100)], weave="PLAIN", gsm=(70, 110),
  price=(1499, 3999), colours=["Pure White", "Blush", "Sky Blue", "Mint", "Lavender", "Mustard", "Bottle Green"],
  usage=["SALWAR_SUIT", "KURTA", "PALAZZO"], occasion=["CASUAL", "FESTIVE"], care="cotton", texture="Airy, relaxed fit",
  pack="Kurta + salwar + dupatta",
  desc="{name} in {colour}: a relaxed kurta with a full, pleated bottom and a dupatta. Fully stitched; elasticated waist with drawstring.")

# ---------------------------------------------------------------- anarkali (incl. Mastani style)
g(cat="anarkali-suits", sellers=["vivah", "rangoli"], scene="anarkali", unit="SET", sizes=WOMEN_SIZES[1:],
  names=["Mastani Floor-Length Anarkali Gown", "Mastani Silk Anarkali Suit", "Kalidar Anarkali Suit", "Georgette Anarkali with Dupatta"],
  kinds=["paisley", "floral", "zari_buti", "kalamkari", "solid"], border=["zari", "gota"], sheen=0.18, material="POLYESTER",
  fibres=[("Polyester", 100)], weave="PLAIN", gsm=(60, 100), price=(1999, 7499),
  colours=["Peacock Blue", "Maroon", "Emerald", "Wine", "Rani Pink", "Navy", "Mustard", "Black"],
  usage=["SALWAR_SUIT", "DRESS"], occasion=["FESTIVE", "PARTY", "BRIDAL"], care="embellished", texture="Flowing many-panelled flare",
  pack="Anarkali + churidar + dupatta",
  desc="{name} in {colour}: a fitted bodice with gold work at the yoke, a floor-sweeping flare of many kalis, a {border} hem, "
       "a churidar and a matching dupatta. The Mastani style is inspired by royal Maratha-court silhouettes.")

# ---------------------------------------------------------------- kurtis
g(cat="kurtis", sellers=["rangoli", "coastal"], scene="kurta_set", scene_kw=dict(bottom=None, dupatta=False), unit="PIECE", sizes=WOMEN_SIZES,
  names=["A-Line Cotton Kurti", "Straight Rayon Kurta", "Kalamkari Print Kurti", "Chikankari Short Kurti", "Ikat Cotton Kurta", "Block Print Flared Kurti"],
  kinds=["floral", "block", "kalamkari", "chikankari", "ikat", "ditsy", "stripes"], material="COTTON", fibres=[("Cotton", 100)], weave="PLAIN",
  gsm=(80, 120), price=(499, 1499), colours=["Mustard", "Indigo", "Rust", "Mint", "Rani Pink", "Ivory", "Bottle Green", "Coral", "Black"],
  usage=["KURTA"], occasion=["CASUAL"], care="cotton", texture="Soft, breathable everyday cotton", pack=None,
  desc="{name} in {colour}: a {length} kurti with {sleeve} sleeves, side slits and a round neck with placket. Pairs with jeans, leggings or palazzos.")

# ---------------------------------------------------------------- blouses & cholis
g(cat="blouses", sellers=["silkhouse", "vivah"], scene="blouse", unit="PIECE", sizes=BLOUSE_SIZES,
  names=["Readymade Silk Saree Blouse", "Brocade Sweetheart Neck Blouse", "Zari Border Boat Neck Blouse", "Embroidered Bridal Choli"],
  kinds=["brocade", "zari_buti", "solid"], sheen=0.22, material="SILK", fibres=[("Silk", 100)], weave="JACQUARD", gsm=(90, 130),
  price=(699, 2999), colours=["Antique Gold", "Maroon", "Bottle Green", "Black", "Crimson", "Navy", "Rani Pink"],
  usage=["SAREE_BLOUSE", "BLOUSE"], occasion=["FESTIVE", "BRIDAL"], care="silk", texture="Lined, padded, with back hooks", pack=None,
  desc="{name} in {colour}: lined and lightly padded, with zari-edged sleeves, back hooks and 1\" margins at the side seams for alterations. "
       "Bust sizes in inches.")

# ---------------------------------------------------------------- dupattas
g(cat="dupattas", sellers=["ikat", "silkhouse", "rangoli"], scene="dupatta", unit="PIECE", sizes=None,
  names=["Bandhani Georgette Dupatta", "Banarasi Silk Dupatta", "Leheriya Chiffon Dupatta", "Phulkari Embroidered Dupatta", "Ikat Cotton Stole"],
  kinds=["bandhani", "zari_buti", "leheriya", "floral", "ikat"], border=["gota", "zari", "printed"], sheen=0.1, material="POLYESTER",
  fibres=[("Polyester", 100)], weave="PLAIN", gsm=(35, 70), price=(399, 1999),
  colours=["Rani Pink", "Saffron", "Parrot Green", "Mustard", "Crimson", "Teal", "Lavender", "Ivory"],
  usage=["DUPATTA", "SCARF"], occasion=["FESTIVE", "CASUAL"], care="synthetic", texture="Light, flowing, with tasselled ends", pack="2.25 m × 1 m",
  desc="{name} in {colour}: 2.25 m long with a {border} border and tasselled ends. Lifts a plain kurta set instantly.")

# ---------------------------------------------------------------- western dresses
g(cat="dresses", sellers=["coastal"], scene="western_dress", unit="PIECE", sizes=WOMEN_SIZES,
  names=["Floral A-Line Midi Dress", "Wrap Dress", "Fit and Flare Party Dress", "Tiered Maxi Dress", "Polka Dot Skater Dress", "Shirt-Collar Midi Dress"],
  styles=["aline", "wrap", "flare", "maxi", "flare", "aline"],
  kinds=["ditsy", "floral", "solid", "abstract", "polka", "checks"], material="VISCOSE", fibres=[("Viscose Rayon", 100)], weave="PLAIN",
  gsm=(90, 130), price=(899, 2499), colours=["Coral", "Black", "Navy", "Lemon", "Sky Blue", "Emerald", "Blush", "Wine"],
  usage=["DRESS"], occasion=["CASUAL", "PARTY"], care="synthetic", texture="Fluid, soft viscose", pack=None,
  desc="{name} in {colour}: lined bodice, concealed side zip and a skirt that moves when you walk. True to size; size up for a relaxed fit.")

# ---------------------------------------------------------------- tops & crop tops
g(cat="tops", sellers=["coastal"], scene="crop_top", unit="PIECE", sizes=WOMEN_SIZES,
  names=["Puff Sleeve Crop Top", "Smocked Crop Top", "Strappy Floral Crop Top", "Halter Neck Crop Top", "Ruffle Hem Peplum Top"],
  styles=["puff", "puff", "strap", "strap", "puff"],
  kinds=["solid", "ditsy", "floral", "solid", "polka", "stripes"], material="COTTON", fibres=[("Cotton", 100)], weave="PLAIN",
  gsm=(90, 130), price=(399, 999), colours=["Lemon", "Blush", "Pure White", "Black", "Sky Blue", "Coral", "Mint", "Lavender"],
  usage=["TOP"], occasion=["CASUAL", "PARTY"], care="cotton", texture="Soft cotton poplin", pack=None,
  desc="{name} in {colour}: a cropped fit that sits at the natural waist, with a smocked back for an easy fit. Pair with high-rise jeans or skirts.")

# ---------------------------------------------------------------- co-ord sets
g(cat="co-ord-sets", sellers=["coastal"], scene="crop_top", scene_kw=dict(coord=True), unit="SET", sizes=WOMEN_SIZES[1:],
  names=["Crop Top and Skirt Co-ord Set", "Printed Co-ord Set", "Linen Blend Co-ord Set", "Festive Crop Top Lehenga Skirt Set"],
  styles=["puff", "strap", "puff", "puff"],
  kinds=["floral", "abstract", "solid", "block"], material="COTTON", fibres=[("Cotton", 100)], weave="PLAIN", gsm=(100, 140),
  price=(1299, 2799), colours=["Lemon", "Coral", "Sky Blue", "Mint", "Rust", "Black"],
  usage=["TOP", "DRESS"], occasion=["PARTY", "CASUAL"], care="cotton", texture="Matching top and skirt", pack="Crop top + skirt",
  desc="{name} in {colour}: a cropped top with a matching A-line midi skirt (elasticated back waist). Wear together or split them up.")

# ---------------------------------------------------------------- men's kurta pyjama
g(cat="mens-kurtas", sellers=["rangoli", "vivah"], scene="kurta_set", scene_kw=dict(bottom="churidar", dupatta=False, length=600, sleeve="full", mens=True, yoke=False),
  unit="SET", sizes=["S", "M", "L", "XL", "XXL"],
  names=["Cotton Kurta Pyjama Set", "Silk Blend Festive Kurta Set", "Linen Kurta Pyjama", "Chikankari Kurta Set for Men"],
  kinds=["solid", "solid", "chikankari", "zari_buti"], material="COTTON", fibres=[("Cotton", 100)], weave="PLAIN", gsm=(100, 150),
  price=(1199, 3499), colours=["Ivory", "Off White", "Navy", "Maroon", "Mustard", "Bottle Green", "Black", "Sky Blue"],
  usage=["KURTA"], occasion=["FESTIVE", "CASUAL"], care="cotton", texture="Breathable with a soft hand", pack="Kurta + churidar pyjama",
  desc="{name} in {colour}: a knee-length kurta with mandarin collar and button placket, side pockets, and a churidar pyjama with drawstring.")

# ---------------------------------------------------------------- t-shirts (retail + bulk tiers)
g(cat="tshirts", sellers=["knit"], scene="tshirt", unit="PIECE", sizes=UNISEX_SIZES, wholesale=True,
  names=["Round Neck Combed Cotton T-Shirt", "V-Neck Cotton T-Shirt", "Graphic Print T-Shirt", "Striped Crew Neck Tee", "Oversized Drop Shoulder Tee", "Polo Collar Cotton T-Shirt"],
  styles=["crew", "v", "crew", "crew", "crew", "crew"], graphics=[None, None, "mountains", "stripe", None, None],
  kinds=["solid"], material="COTTON", fibres=[("Cotton", 100)], weave="KNIT", gsm=(160, 220), price=(299, 799),
  colours=["Black", "Pure White", "Navy", "Heather Grey", "Bottle Green", "Maroon", "Mustard", "Sky Blue"],
  usage=["TOP"], occasion=["CASUAL"], care="knit", texture="Bio-washed 180 GSM single jersey", pack=None,
  desc="{name} in {colour}: bio-washed combed cotton single jersey with a ribbed neck and twin-needle hems. Pre-shrunk. "
       "Bulk pricing applies automatically from 10 pieces (great for teams and events).")

# ---------------------------------------------------------------- nightwear
g(cat="nighties", sellers=["nidra"], scene="nighty", unit="PIECE", sizes=NIGHTY_SIZES,
  names=["Printed Cotton Nighty", "Front-Open Cotton Nighty", "Rayon Night Gown", "Hakoba Yoke Cotton Nighty", "Floral Maxi Nighty"],
  kinds=["ditsy", "floral", "polka", "paisley", "block"], material="COTTON", fibres=[("Cotton", 100)], weave="PLAIN", gsm=(90, 120),
  price=(449, 999), colours=["Powder Blue", "Blush", "Mint", "Lavender", "Peach", "Lemon", "Sky Blue"],
  usage=["DRESS"], occasion=["HOME"], care="cotton", texture="Soft, breathable, colour-fast", pack=None,
  desc="{name} in {colour}: ankle-length, with a contrast yoke, puff sleeves, front buttons and side pockets. Soft enough to sleep in, smart enough to answer the door.")
g(cat="night-suits", sellers=["nidra"], scene="night_suit", unit="SET", sizes=["S", "M", "L", "XL", "XXL"],
  names=["Cotton Pyjama Night Suit", "Satin Night Suit", "Checked Flannel Pyjama Set", "Printed Shorts Night Set"],
  kinds=["polka", "solid", "checks", "ditsy"], material="COTTON", fibres=[("Cotton", 100)], weave="PLAIN", gsm=(110, 150),
  price=(699, 1499), colours=["Blush", "Navy", "Sky Blue", "Lavender", "Mint", "Maroon"],
  usage=["TOP", "TROUSER"], occasion=["HOME"], care="cotton", texture="Soft and roomy", pack="Shirt + pyjama",
  desc="{name} in {colour}: a button-down shirt with contrast piping and a chest pocket, and pyjamas with an elasticated, drawstring waist.")

# How many products each template yields
COUNTS = {"sarees": 3, "lehenga-cholis": 4, "salwar-suits": 4, "anarkali-suits": 6, "kurtis": 9, "blouses": 6, "dupattas": 6, "dresses": 7,
          "tops": 7, "co-ord-sets": 4, "mens-kurtas": 6, "tshirts": 7, "nighties": 6, "night-suits": 5}


# The name decides the material (a "Rayon Kurta" is never 100% cotton). First match wins.
NAME_MATERIAL = [
    ("Silk Blend", "SILK", [("Silk", 50), ("Cotton", 50)], None), ("Linen Blend", "LINEN", [("Linen", 55), ("Cotton", 45)], None),
    ("Chanderi", "SILK", [("Silk", 60), ("Cotton", 40)], None), ("Crepe Silk", "SILK", [("Silk", 100)], "CREPE"),
    ("Cotton", "COTTON", [("Cotton", 100)], None), ("Linen", "LINEN", [("Linen", 100)], None), ("Rayon", "VISCOSE", [("Viscose Rayon", 100)], None),
    ("Georgette", "POLYESTER", [("Polyester", 100)], None), ("Chiffon", "POLYESTER", [("Polyester", 100)], None),
    ("Organza", "POLYESTER", [("Polyester", 100)], None), ("Satin", "POLYESTER", [("Polyester", 100)], "SATIN"),
    ("Flannel", "COTTON", [("Cotton", 100)], "TWILL"), ("Silk", "SILK", [("Silk", 100)], None),
    ("Tant", "COTTON", [("Cotton", 100)], None), ("Hakoba", "COTTON", [("Cotton", 100)], None),
]


def material_for(name: str, t: dict) -> tuple[str, list, str]:
    for kw, mat, fibres, weave in NAME_MATERIAL:
        if kw in name:
            return mat, fibres, weave or t["weave"]
    return t["material"], t["fibres"], t["weave"]


def slugify(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def price99(x: float) -> float:
    return float(max(99, round(x / 100) * 100 - 1))


def size_stock(size: str, sizes: list[str]) -> int:
    """Middle sizes stock deepest; a few sizes deliberately sold out or nearly out (for the demo)."""
    mid = len(sizes) / 2
    depth = max(1, round(14 - 4 * abs(sizes.index(size) - mid)))
    roll = G_RNG.random()
    if roll < 0.07:
        return 0
    if roll < 0.16:
        return G_RNG.randint(1, 3)
    return depth + G_RNG.randint(0, 10)


def build_garments(sku_start: int, used_slugs: set[str]) -> tuple[list[dict], list[dict]]:
    """Returns (products, render_jobs). Each job: {file, scene, colour, kind, seed, kw}."""
    products: list[dict] = []
    jobs: list[dict] = []
    sku = sku_start
    per_cat: dict[str, int] = {}
    for t in GT:
        n_for_template = COUNTS[t["cat"]] if sum(1 for x in GT if x["cat"] == t["cat"]) == 1 else max(2, COUNTS[t["cat"]] // 2 + 1)
        for i in range(n_for_template):
            per_cat[t["cat"]] = per_cat.get(t["cat"], 0) + 1
            seller = t["sellers"][i % len(t["sellers"])]
            name = t["names"][i % len(t["names"])]
            kind = t["kinds"][i % len(t["kinds"])]
            if i >= len(t["names"]):  # second round of names: vary with the print
                name = f"{ {'floral': 'Floral', 'ditsy': 'Ditsy Floral', 'paisley': 'Paisley', 'block': 'Block Print', 'bandhani': 'Bandhani', 'polka': 'Polka Dot', 'stripes': 'Striped', 'checks': 'Checked', 'solid': 'Classic', 'brocade': 'Brocade', 'zari_buti': 'Zari Buti', 'ikat': 'Ikat', 'kalamkari': 'Kalamkari', 'chikankari': 'Chikankari', 'leheriya': 'Leheriya', 'abstract': 'Abstract Print', 'temple': 'Temple'}[kind]} {name}"
            slug = base = slugify(name)
            k = 2
            while slug in used_slugs:
                slug = f"{base}-{k}"
                k += 1
            used_slugs.add(slug)
            n_col = G_RNG.choice([1, 2, 2, 3, 3, 4])
            colours = G_RNG.sample(t["colours"], min(n_col, len(t["colours"])))
            price = price99(G_RNG.uniform(*t["price"]))
            border = G_RNG.choice(t["border"]) if t.get("border") else None
            style = (t.get("styles") or [None])[i % len(t.get("styles") or [None])]
            graphic = (t.get("graphics") or [None])[i % len(t.get("graphics") or [None])]
            sizes = t["sizes"]
            gsm = G_RNG.randint(*t["gsm"])
            material, fibres, weave = material_for(name, t)
            occasion = G_RNG.sample(t["occasion"], k=min(len(t["occasion"]), G_RNG.choice([1, 2])))
            length = G_RNG.choice(["knee-length", "calf-length", "hip-length"])
            sleeve = G_RNG.choice(["three-quarter", "short", "full"])
            desc = t["desc"].format(name=name, colour=colours[0], border={"zari": "gold zari", "temple": "temple", "gota": "gota patti",
                                                                           "printed": "printed"}.get(border or "", "contrast"),
                                    length=length, sleeve=sleeve)
            if len(colours) > 1:
                desc += f" Also available in {', '.join(colours[1:])}."
            mrp_factor = G_RNG.choice([1.0, 1.25, 1.4, 1.6, 2.0])
            variants = []
            for ci, cname in enumerate(colours):
                chex, cfam = COLOUR[cname]
                file = f"{slug}-{slugify(cname)}.jpg"
                seed = 7000 + len(jobs) * 13
                kw: dict = {}
                if t["scene"] == "saree":
                    kw = dict(border=border or "zari", sheen=t.get("sheen", 0.2), texture="slub" if t.get("handloom") and t["material"] == "COTTON" else "weave")
                elif t["scene"] == "lehenga":
                    kw = dict(border=border or "gota", sheen=t.get("sheen", 0.2))
                elif t["scene"] == "anarkali":
                    kw = dict(border=border or "zari", sheen=t.get("sheen", 0.15))
                elif t["scene"] == "kurta_set":
                    kw = dict(t.get("scene_kw", {}))
                    if t["cat"] == "kurtis":
                        kw.update(length={"knee-length": 600, "calf-length": 660, "hip-length": 520}[length],
                                  sleeve={"three-quarter": "three_quarter", "short": "short", "full": "full"}[sleeve], yoke=kind != "chikankari")
                elif t["scene"] == "western_dress":
                    kw = dict(style=style or "aline")
                elif t["scene"] == "crop_top":
                    kw = dict(style=style or "puff", skirt=chex if t.get("scene_kw", {}).get("coord") else None)
                elif t["scene"] == "tshirt":
                    kw = dict(style="v" if style == "v" else "crew", graphic=graphic, kind_override="stripes" if graphic == "stripe" else None)
                elif t["scene"] == "dupatta":
                    kw = dict(border=border or "gota", sheen=t.get("sheen", 0.0))
                elif t["scene"] == "blouse":
                    kw = dict(sheen=t.get("sheen", 0.2), neck=["sweetheart", "round", "boat"][i % 3])
                jobs.append({"file": file, "scene": t["scene"], "colour": chex, "kind": kind, "seed": seed, "kw": kw})
                for size in (sizes or [None]):
                    sku += 1
                    vprice = price if ci == 0 else price99(price * G_RNG.uniform(0.97, 1.06))
                    if size in ("XXL", "3XL", "42", "44"):
                        vprice = price99(vprice * 1.05)
                    stock = size_stock(size, sizes) if size else (0 if G_RNG.random() < 0.06 else G_RNG.choice([2, 4, 6, 9, 14, 22]))
                    tiers = []
                    if t.get("wholesale"):
                        tiers = [{"minQuantity": q, "unitPrice": float(round(vprice * f))} for q, f in ((10, 0.9), (25, 0.82), (50, 0.75))]
                        stock = stock * 12 + 40
                    variants.append({
                        "sku": f"TK-{seller[:3].upper()}-{sku}",
                        "colourName": cname, "colourHex": chex, "colourFamily": cfam, "designName": None, "sizeLabel": size,
                        "widthInches": None, "packLabel": t.get("pack"),
                        "basePrice": vprice, "mrp": price99(vprice * mrp_factor) if mrp_factor > 1 else vprice,
                        "moq": 1.0, "qtyStep": 1.0, "stock": stock, "lowStockThreshold": 3,
                        "tiers": tiers, "image": file if size in (None, sizes[0] if sizes else None) else None,
                    })
            detail_file = f"{slug}-detail.jpg"
            jobs.append({"file": detail_file, "scene": "fabric_detail", "colour": COLOUR[colours[0]][0], "kind": kind, "seed": 9100 + len(jobs) * 7,
                         "kw": dict(sheen=t.get("sheen", 0.0) or 0.0, border=border, texture="knit" if t["weave"] == "KNIT" else "weave")})
            products.append({
                "key": slug, "seller": seller, "category": t["cat"], "name": name, "slug": slug, "description": desc,
                "material": material, "fibres": [{"fibre": f, "percentage": p} for f, p in fibres],
                "pattern": MOTIF_PATTERN[kind], "weaveType": weave, "texture": t["texture"], "gsm": gsm,
                "usageTags": t["usage"], "occasionTags": occasion, "priceUnit": t["unit"],
                "retail": True, "wholesale": bool(t.get("wholesale")), "handloom": bool(t.get("handloom")),
                "care": CARE["silk" if material == "SILK" and t["care"] != "embellished" else ("cotton" if material in ("COTTON", "LINEN") and t["care"] == "synthetic" else t["care"])],
                "shipping": SHIP,
                "publishedDaysAgo": G_RNG.choice([G_RNG.randint(0, 10), G_RNG.randint(5, 45), G_RNG.randint(20, 150)]),
                "variants": variants,
                "extraImages": [{"file": detail_file, "alt": f"Close-up of the {name.lower()} fabric and print"}],
            })
    return products, jobs
