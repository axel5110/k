
const DATA_API = "https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/prix-des-carburants-en-france-flux-instantane-v2/records";
const GEO_COMMUNES = "https://geo.api.gouv.fr/communes";
const NOMINATIM_REVERSE = "https://nominatim.openstreetmap.org/reverse";
const OVERPASS_API = "https://overpass-api.de/api/interpreter";
const STATION_PAGE = "https://www.prix-carburants.gouv.fr/station/";

const FUEL_FIELDS = {
  gazole: { price: ["gazole_prix", "prix_gazole"], update: ["gazole_maj", "maj_gazole"], label: "Gazole" },
  sp95: { price: ["sp95_prix", "prix_sp95"], update: ["sp95_maj", "maj_sp95"], label: "SP95" },
  sp98: { price: ["sp98_prix", "prix_sp98"], update: ["sp98_maj", "maj_sp98"], label: "SP98" },
  e10: { price: ["e10_prix", "prix_e10"], update: ["e10_maj", "maj_e10"], label: "E10" },
  e85: { price: ["e85_prix", "prix_e85"], update: ["e85_maj", "maj_e85"], label: "E85" },
  gplc: { price: ["gplc_prix", "prix_gplc"], update: ["gplc_maj", "maj_gplc"], label: "GPLc" }
};

const BRAND_PATTERNS = [
  { brand: "TotalEnergies", key: "totalenergies", keys: ["totalenergies", "total energies", "total energie", "total énergie", "total access", "total"] },
  { brand: "E.Leclerc", key: "leclerc", keys: ["e.leclerc", "e leclerc", "leclerc"] },
  { brand: "Intermarché", key: "intermarche", keys: ["intermarché", "intermarche", "inter marché"] },
  { brand: "Carrefour Market", key: "carrefourmarket", keys: ["carrefour market"] },
  { brand: "Carrefour", key: "carrefour", keys: ["carrefour"] },
  { brand: "Auchan", key: "auchan", keys: ["auchan"] },
  { brand: "Super U", key: "superu", keys: ["super u", "hyper u", "u express", "systeme u", "système u", "station u"] },
  { brand: "Avia", key: "avia", keys: ["avia"] },
  { brand: "Esso", key: "esso", keys: ["esso"] },
  { brand: "Shell", key: "shell", keys: ["shell"] },
  { brand: "BP", key: "bp", keys: ["bp"] },
  { brand: "ENI", key: "autre", keys: ["eni", "agip"] },
  { brand: "Dyneff", key: "autre", keys: ["dyneff"] },
  { brand: "Netto", key: "autre", keys: ["netto"] },
  { brand: "Casino", key: "autre", keys: ["casino"] },
  { brand: "Cora", key: "autre", keys: ["cora"] }
];

const PARIS_CENTER = { lat: 48.8566, lon: 2.3522 };
const TERGNIER_CENTER = { lat: 49.6566, lon: 3.2870 };

const clean = (v) => String(v ?? "").replace(/[<>"']/g, "").trim();
const normalize = (v) => clean(v).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

function toNumberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(String(value).replace(",", ".").trim());
  return Number.isFinite(n) ? n : null;
}

function clampRadius(value) {
  const n = toNumberOrNull(value);
  if (n === null) return null;
  return Math.min(Math.max(n, 5), 80);
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=120",
      "Access-Control-Allow-Origin": "*"
    }
  });
}

function badStationName(name) {
  const n = normalize(name);
  return !n ||
    n === "placeholdertitre" ||
    n === "placeholder-titre" ||
    n.includes("placeholder") ||
    n.includes("prix carburants") ||
    n.includes("prix des carburants") ||
    n.includes("informations du point de vente") ||
    n.includes("information du point de vente") ||
    n.includes("site gouvernemental") ||
    n.includes("gouvernemental") ||
    n.includes("en france") ||
    n === "stationservice" ||
    n === "station service";
}

function detectBrandInfo(text) {
  const t = normalize(text);
  for (const rule of BRAND_PATTERNS) {
    if (rule.keys.some(k => t.includes(normalize(k)))) {
      return { brand: rule.brand, logoKey: rule.key };
    }
  }
  return { brand: "", logoKey: "autre" };
}

function cleanStationNameWithLogo(name, fallback = "") {
  const source = badStationName(name) ? fallback : name;
  const info = detectBrandInfo(source);

  if (info.brand) {
    return {
      name: info.brand,
      rawName: source,
      logoKey: info.logoKey,
      brandName: info.brand,
      nameSource: "Enseigne reconnue"
    };
  }

  const safe = badStationName(source) ? "" : clean(source);
  return {
    name: safe || fallback || "Station-service",
    rawName: safe || fallback || "",
    logoKey: "autre",
    brandName: "",
    nameSource: safe ? "Nom station" : "Station"
  };
}

function decodeEntities(value) {
  return String(value || "")
    .replace(/\\u002F/g, "/")
    .replace(/\\u003C/g, "<")
    .replace(/\\u003E/g, ">")
    .replace(/\\u0026/g, "&")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function stripHtml(value) {
  return decodeEntities(value)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractBrandFromOfficialHtml(html) {
  const raw = decodeEntities(html);
  const text = stripHtml(raw);

  // 1) Cherche explicitement la ligne "Marque"
  const marquePatterns = [
    /Marque\s*<\/[^>]+>\s*<[^>]+>\s*([^<]{2,80})/i,
    /<[^>]*>\s*Marque\s*<\/[^>]+>\s*<[^>]*>\s*([^<]{2,80})/i,
    /"marque"\s*:\s*"([^"]{2,80})"/i,
    /'marque'\s*:\s*'([^']{2,80})'/i,
    /Marque\s*[:：]\s*([A-Za-zÀ-ÿ0-9 .'\-]{2,80})/i,
    /Enseigne\s*[:：]\s*([A-Za-zÀ-ÿ0-9 .'\-]{2,80})/i,
    /Opérateur\s*[:：]\s*([A-Za-zÀ-ÿ0-9 .'\-]{2,80})/i,
    /Operateur\s*[:：]\s*([A-Za-zÀ-ÿ0-9 .'\-]{2,80})/i
  ];

  for (const pattern of marquePatterns) {
    const m = raw.match(pattern) || text.match(pattern);
    if (m && m[1]) {
      const candidate = stripHtml(m[1]).replace(/[|•].*$/g, "").trim();
      const info = detectBrandInfo(candidate);
      if (info.brand) return info.brand;
      if (!badStationName(candidate) && candidate.length >= 2) return candidate;
    }
  }

  // 2) Cherche dans le texte complet uniquement les marques connues
  const info = detectBrandInfo(text);
  if (info.brand) return info.brand;

  return "";
}

function extractOfficialName(html) {
  const brand = extractBrandFromOfficialHtml(html);
  if (brand) return brand;

  const patterns = [
    /<h1[^>]*>([\s\S]*?)<\/h1>/i,
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
    /<title[^>]*>([\s\S]*?)<\/title>/i
  ];

  for (const pattern of patterns) {
    const m = html.match(pattern);
    if (m && m[1]) {
      const raw = stripHtml(m[1])
        .replace(/Prix des carburants/gi, "")
        .replace(/prix-carburants\.gouv\.fr/gi, "")
        .replace(/Station-service/gi, "")
        .replace(/^[-|–]+|[-|–]+$/g, "")
        .trim();

      if (!badStationName(raw) && raw.length >= 3) return raw;
    }
  }

  return "";
}

async function getOfficialName(id) {
  if (!id) return "";
  try {
    const r = await fetch(`${STATION_PAGE}${encodeURIComponent(id)}`, {
      headers: {
        "Accept": "text/html",
        "User-Agent": "Carburio/1.0 (+https://carburio.com)"
      }
    });
    if (!r.ok) return "";
    return extractOfficialName(await r.text());
  } catch {
    return "";
  }
}

function coordToDecimal(value) {
  const n = toNumberOrNull(value);
  if (n === null) return null;
  return Math.abs(n) > 1000 ? n / 100000 : n;
}

function getCoords(row) {
  const lat = coordToDecimal(row.latitude);
  const lon = coordToDecimal(row.longitude);
  return lat !== null && lon !== null ? { lat, lon } : null;
}

function haversineKm(a, b) {
  if (!a || !b) return null;
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLon = (b.lon - a.lon) * Math.PI / 180;
  const lat1 = a.lat * Math.PI / 180;
  const lat2 = b.lat * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function formatDistance(km) {
  if (km === null || !Number.isFinite(km)) return "";
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1).replace(".", ",")} km`;
}

function getFirst(row, fields) {
  for (const f of fields) {
    if (row[f] !== undefined && row[f] !== null && row[f] !== "") return row[f];
  }
  return "";
}

function getPrice(row, fuel) {
  const value = getFirst(row, FUEL_FIELDS[fuel].price);
  const n = toNumberOrNull(value);
  return n !== null && n > 0 ? n : null;
}

function getUpdate(row, fuel) {
  return getFirst(row, FUEL_FIELDS[fuel].update);
}

function formatDate(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return clean(value);
  return `${d.toLocaleDateString("fr-FR")} ${d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`;
}

async function cityCenter(q) {
  const query = clean(q);
  const n = normalize(query);

  if (query === "02700" || n.includes("tergnier")) {
    return { ...TERGNIER_CENTER, label: "Tergnier", radiusKm: 45 };
  }

  if (n === "paris" || /^750(0[1-9]|1[0-9]|20)$/.test(query)) {
    return { ...PARIS_CENTER, label: "Paris", radiusKm: 18 };
  }

  if (/^\d{5}$/.test(query)) {
    const params = new URLSearchParams({
      codePostal: query,
      fields: "nom,codesPostaux,centre",
      format: "json",
      limit: "1"
    });

    const r = await fetch(`${GEO_COMMUNES}?${params.toString()}`, { headers: { "Accept": "application/json" } });
    if (r.ok) {
      const data = await r.json();
      const c = data?.[0];
      if (c?.centre?.coordinates?.length === 2) {
        return { lon: c.centre.coordinates[0], lat: c.centre.coordinates[1], label: c.nom || query, radiusKm: 40 };
      }
    }
  }

  const params = new URLSearchParams({
    nom: query,
    fields: "nom,codesPostaux,centre",
    boost: "population",
    limit: "1"
  });

  const r = await fetch(`${GEO_COMMUNES}?${params.toString()}`, { headers: { "Accept": "application/json" } });
  if (!r.ok) return null;

  const data = await r.json();
  const c = data?.[0];

  if (c?.centre?.coordinates?.length === 2) {
    return { lon: c.centre.coordinates[0], lat: c.centre.coordinates[1], label: c.nom || query, radiusKm: 40 };
  }

  return null;
}

async function postcodeFromPosition(lat, lon) {
  try {
    const params = new URLSearchParams({ format: "jsonv2", lat: String(lat), lon: String(lon), zoom: "18", addressdetails: "1" });
    const r = await fetch(`${NOMINATIM_REVERSE}?${params.toString()}`, {
      headers: { "Accept": "application/json", "User-Agent": "Carburio/1.0 (+https://carburio.com)" }
    });
    if (!r.ok) return "";
    const data = await r.json();
    return clean(data.address?.postcode || data.address?.city || "");
  } catch {
    return "";
  }
}

async function fetchFuelRowsAround(center, radiusKm) {
  const radiusMeters = Math.round(radiusKm * 1000);

  const params = new URLSearchParams({
    lang: "fr",
    timezone: "Europe/Paris",
    limit: "100",
    where: `within_distance(geom, geom'POINT(${center.lon} ${center.lat})', ${radiusMeters}m)`
  });

  const r = await fetch(`${DATA_API}?${params.toString()}`, { headers: { "Accept": "application/json" } });

  if (!r.ok) {
    const txt = await r.text();
    throw new Error(`API carburants ${r.status}: ${txt.slice(0, 160)}`);
  }

  const data = await r.json();
  return data.results || [];
}

async function fetchOsmNameForStation(lat, lon) {
  if (lat === null || lon === null) return "";

  try {
    const query = `
      [out:json][timeout:8];
      (
        node["amenity"="fuel"](around:900,${lat},${lon});
        way["amenity"="fuel"](around:900,${lat},${lon});
        relation["amenity"="fuel"](around:900,${lat},${lon});
      );
      out center tags 20;
    `;

    const body = "data=" + encodeURIComponent(query);

    const r = await fetch(OVERPASS_API, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "User-Agent": "Carburio/1.0 (+https://carburio.com)"
      },
      body
    });

    if (!r.ok) return "";

    const data = await r.json();
    const elements = data.elements || [];
    let best = null;

    for (const el of elements) {
      const elLat = el.lat ?? el.center?.lat;
      const elLon = el.lon ?? el.center?.lon;
      if (!elLat || !elLon) continue;

      const dist = haversineKm({ lat, lon }, { lat: elLat, lon: elLon });
      if (dist === null || dist > 1.0) continue;

      const tags = el.tags || {};
      const raw = clean([tags.brand, tags.name, tags.operator].filter(Boolean).join(" "));
      if (!raw) continue;

      const info = detectBrandInfo(raw);
      const score = info.brand ? 0 : 1;

      if (!best || score < best.score || dist < best.dist) {
        best = {
          name: info.brand || raw,
          score,
          dist
        };
      }
    }

    return best?.name || "";
  } catch {
    return "";
  }
}

function fallbackName(row) {
  const direct = clean(row.nom_station || row.nom || row.enseigne || row.marque || row.name);
  if (!badStationName(direct)) {
    const info = detectBrandInfo(direct);
    return info.brand || direct;
  }

  const text = [row.adresse, row.ville, row.services_service, row.horaires_jour].flat().join(" ");
  const brand = detectBrandInfo(text).brand;
  if (brand) return brand;

  if (row.ville) return `Station-service – ${clean(row.ville)}`;
  if (row.adresse) return `Station-service – ${clean(row.adresse)}`;
  return "Station-service";
}

async function apiCarburants(request) {
  const url = new URL(request.url);
  let q = clean(url.searchParams.get("q"));
  const fuel = normalize(url.searchParams.get("fuel") || "e10").replace("prix_", "");
  const requestedRadius = clampRadius(url.searchParams.get("radius"));

  const latParam = url.searchParams.get("lat");
  const lonParam = url.searchParams.get("lon");
  const lat = toNumberOrNull(latParam);
  const lon = toNumberOrNull(lonParam);
  const hasRealPosition = lat !== null && lon !== null && !(lat === 0 && lon === 0);

  if (!FUEL_FIELDS[fuel]) {
    return json({ error: "Carburant non reconnu", results: [] }, 400);
  }

  let searchCenter = null;
  let distanceCenter = null;

  if (q) {
    searchCenter = await cityCenter(q);
    distanceCenter = hasRealPosition ? { lat, lon, label: "Votre position" } : searchCenter;
  } else if (hasRealPosition) {
    q = await postcodeFromPosition(lat, lon);
    searchCenter = { lat, lon, label: "Votre position", radiusKm: 40 };
    distanceCenter = searchCenter;
  } else {
    return json({ error: "Ville, code postal ou vraie position manquante", results: [] }, 400);
  }

  if (!searchCenter) {
    return json({ error: "Ville introuvable", detail: "Essaie avec un code postal ou une ville plus précise.", results: [] }, 404);
  }

  if (requestedRadius !== null) {
    searchCenter.radiusKm = requestedRadius;
  }

  let rows = await fetchFuelRowsAround(searchCenter, searchCenter.radiusKm);

  if (rows.length < 3 && requestedRadius === null) {
    rows = await fetchFuelRowsAround(searchCenter, Math.min(searchCenter.radiusKm + 25, 65));
    searchCenter.radiusKm = Math.min(searchCenter.radiusKm + 25, 65);
  }

  async function buildResults(chosenFuel) {
    const seen = new Set();

    let base = rows.map(row => {
      const id = clean(row.id || `${row.adresse}-${row.cp}-${row.ville}`);
      if (seen.has(id)) return null;
      seen.add(id);

      const price = getPrice(row, chosenFuel);
      if (!price) return null;

      const coords = getCoords(row);
      const distanceKm = haversineKm(distanceCenter, coords);
      const distFromSearch = haversineKm(searchCenter, coords);

      if (distFromSearch !== null && distFromSearch > searchCenter.radiusKm) return null;

      const fallback = fallbackName(row);
      const identity = cleanStationNameWithLogo(fallback, fallback);

      return {
        id,
        name: identity.name,
        rawName: identity.rawName,
        logoKey: identity.logoKey,
        brandName: identity.brandName,
        nameSource: identity.nameSource,
        address: clean(row.adresse),
        cp: clean(row.cp),
        city: clean(row.ville),
        price,
        displayedFuel: chosenFuel,
        selectedFuelUnavailable: chosenFuel !== fuel,
        updateDateText: formatDate(getUpdate(row, chosenFuel)),
        lat: coords?.lat ?? null,
        lon: coords?.lon ?? null,
        distanceKm,
        distanceText: formatDistance(distanceKm)
      };
    }).filter(Boolean).sort((a, b) => {
      if (a.price !== b.price) return a.price - b.price;
      if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
      return 0;
    }).slice(0, 20);

    base = await Promise.all(base.map(async item => {
      // 1) Page officielle : on cherche la vraie ligne "Marque".
      const official = await getOfficialName(item.id);
      if (official && !badStationName(official)) {
        const identity = cleanStationNameWithLogo(official, item.name);
        if (identity.brandName || !badStationName(identity.name)) {
          return {
            ...item,
            name: identity.name,
            rawName: official,
            logoKey: identity.logoKey,
            brandName: identity.brandName,
            nameSource: identity.brandName ? "Enseigne officielle" : "Nom officiel"
          };
        }
      }

      // 2) Sinon OSM autour de la station précise.
      if (!item.brandName) {
        const osmName = await fetchOsmNameForStation(item.lat, item.lon);
        if (osmName && !badStationName(osmName)) {
          const identity = cleanStationNameWithLogo(osmName, item.name);
          return {
            ...item,
            name: identity.name,
            rawName: osmName,
            logoKey: identity.logoKey,
            brandName: identity.brandName,
            nameSource: identity.brandName ? "Enseigne reconnue OSM" : "Nom OSM"
          };
        }
      }

      // 3) Nettoyage final des faux noms.
      if (badStationName(item.name) || badStationName(item.rawName)) {
        return {
          ...item,
          name: item.city ? `Station-service – ${item.city}` : "Station-service",
          rawName: "",
          logoKey: "autre",
          brandName: "",
          nameSource: "Station"
        };
      }

      return item;
    }));

    return base;
  }

  let results = await buildResults(fuel);
  let fallbackFuel = "";

  if (!results.length) {
    for (const f of ["gazole", "sp95", "sp98", "e10", "e85", "gplc"].filter(x => x !== fuel)) {
      const alt = await buildResults(f);
      if (alt.length) {
        results = alt;
        fallbackFuel = f;
        break;
      }
    }
  }

  const message = fallbackFuel
    ? `Aucun prix ${FUEL_FIELDS[fuel].label} trouvé. Affichage des stations proches avec ${FUEL_FIELDS[fallbackFuel].label}.`
    : `${results.length} station(s) trouvée(s) autour de ${searchCenter.label}.`;

  return json({
    meta: {
      q,
      fuel,
      searchCenter: { lat: searchCenter.lat, lon: searchCenter.lon, label: searchCenter.label },
      distanceCenter: distanceCenter ? { lat: distanceCenter.lat, lon: distanceCenter.lon, label: distanceCenter.label } : null,
      radiusKm: searchCenter.radiusKm,
      requestedRadiusKm: requestedRadius,
      rowsFoundBeforeFuelFilter: rows.length,
      priceFieldsUsed: FUEL_FIELDS[fuel].price,
      fallbackFuel,
      nameFix: "V13 cherche la vraie ligne Marque officielle puis OSM",
      message
    },
    results
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/api/carburants") {
      try {
        return await apiCarburants(request);
      } catch (error) {
        return json({
          error: "Impossible de charger les carburants",
          detail: String(error.message || error),
          results: []
        }, 502);
      }
    }

    return env.ASSETS.fetch(request);
  }
};
