/**
 * Pulls on-sale CHEER / My Band Sabula concerts from UrNextEvent and writes
 * them into the HTML so search engines can see dates, venues, prices and
 * ticket links. The embed stays for checkout.
 *
 * Run before deploy: npm run events:sync
 * If UrNextEvent cannot be reached, existing pages are left as they are.
 */
import { mkdirSync, readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = "https://cheerorganisationltd.com";
const ORGANISER = "my-band-sabula";
const API = `https://urnextevent.com/api/embed/organisers/${ORGANISER}`;
const FALLBACK_IMAGE = `${SITE}/assets/whats-on2.jpg`;
const LOCAL_POSTERS = {
  "boxing-day-with-my-band-sabula": `${SITE}/assets/boxing-day-poster.jpg`,
};

function eventImage(event) {
  if (!event) return FALLBACK_IMAGE;
  return LOCAL_POSTERS[event.slug] || event.image || FALLBACK_IMAGE;
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const manifestPath = join(root, "content", "events-manifest.json");

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function jsonScript(data) {
  const json = JSON.stringify(data, null, 2).replace(/</g, "\\u003c");
  return `<script type="application/ld+json">\n${json}\n  </script>`;
}

function replaceMarked(html, name, content) {
  const start = `<!-- ${name}:start -->`;
  const end = `<!-- ${name}:end -->`;
  const pattern = new RegExp(`${start}[\\s\\S]*?${end}`);
  if (!pattern.test(html)) {
    throw new Error(`Missing ${start} in a page the ticket sync needs to update.`);
  }
  return html.replace(pattern, `${start}\n${content.trim()}\n${end}`);
}

function money(amount, symbol) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return "";
  const sign = symbol || "£";
  return n % 1 === 0 ? `${sign}${n.toFixed(0)}` : `${sign}${n.toFixed(2)}`;
}

function listJoin(items) {
  if (items.length <= 1) return items[0] || "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function activeTickets(event) {
  return (event.ticketTypes || []).filter((ticket) => ticket && ticket.onSale !== false);
}

function lowestPrice(event) {
  const prices = activeTickets(event)
    .map((ticket) => Number(ticket.price))
    .filter((price) => Number.isFinite(price));
  if (!prices.length) return null;
  return Math.min(...prices);
}

function perGuest(ticket) {
  const match =
    /(\d+)\s+guests?/i.exec(ticket.description || "") ||
    /\bfor\s+(\d+)\b/i.exec(ticket.name || "");
  const count = match ? Number(match[1]) : 0;
  if (!count || !Number.isFinite(Number(ticket.price))) return "";
  return `${money(Number(ticket.price) / count, ticket ? "£" : "£")} a guest`;
}

function priceLines(event) {
  return activeTickets(event).map((ticket) => {
    const each = perGuest(ticket);
    const soldOut = event.soldOut || ticket.available === 0;
    const status = soldOut ? " — sold out" : "";
    const share = each ? ` (${each})` : "";
    return `${ticket.name} — ${money(ticket.price, event.currencySymbol)}${share}${status}`;
  });
}

function availability(event, ticket) {
  if (event.soldOut || ticket.available === 0 || ticket.onSale === false) {
    return "https://schema.org/SoldOut";
  }
  return "https://schema.org/InStock";
}

function performers(event) {
  const people = [
    {
      "@type": "MusicGroup",
      "@id": `${SITE}/sabula.html#group`,
      name: "My Band Sabula",
      url: `${SITE}/sabula.html`,
    },
  ];
  const seen = new Set(["my band sabula"]);
  const text = event.description || "";
  for (const match of text.matchAll(/\bDJ\s+([A-Za-z]+)/gi)) {
    const name = `DJ ${match[1].charAt(0).toUpperCase()}${match[1].slice(1).toLowerCase()}`;
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    people.push({ "@type": "Person", name });
  }
  if (/\btheo\b/i.test(text)) people.push({ "@type": "Person", name: "Theo" });
  return people;
}

function supportingActs(event) {
  return performers(event)
    .filter((person) => person["@type"] === "Person")
    .map((person) => person.name);
}

function formatWhen(event) {
  const timeZone = event.timezone || "Europe/London";
  const start = new Date(event.startDate);
  const end = event.endDate ? new Date(event.endDate) : null;
  const date = new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone,
  }).format(start);
  const clock = {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone,
  };
  const startTime = new Intl.DateTimeFormat("en-GB", clock).format(start);
  const endTime = end ? new Intl.DateTimeFormat("en-GB", clock).format(end) : "";
  const range = endTime ? `${startTime}–${endTime}` : startTime;
  return { date, startTime, endTime, range, label: `${date}, ${range}` };
}

function addressLines(location) {
  const address = location?.address;
  if (!address || typeof address === "string") {
    return {
      place: location?.name || "Venue to be confirmed",
      line: [location?.name, typeof address === "string" ? address : ""]
        .filter(Boolean)
        .join(", "),
    };
  }
  const street = address.streetAddress || "";
  const locality = [address.addressLocality, address.postalCode].filter(Boolean).join(" ");
  const line = [location.name, street, locality].filter(Boolean).join(", ");
  return { place: location.name || street || "Venue to be confirmed", line };
}

function extractEventLd(html) {
  const pattern = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  let match = pattern.exec(html);
  while (match) {
    try {
      const data = JSON.parse(match[1]);
      const nodes = Array.isArray(data) ? data : data["@graph"] || [data];
      for (const node of nodes) {
        const type = node["@type"];
        const types = Array.isArray(type) ? type : [type];
        if (types.some((item) => item === "Event" || item === "MusicEvent")) return node;
      }
    } catch {
      /* The public page can contain other JSON blocks. */
    }
    match = pattern.exec(html);
  }
  return null;
}

async function enrich(event) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(event.eventUrl, { signal: controller.signal });
    if (!response.ok) return event;
    const html = await response.text();
    const ld = extractEventLd(html);
    if (!ld) return event;
    return {
      ...event,
      location: ld.location || { "@type": "Place", name: event.venue },
      startDate: ld.startDate || event.startDate,
      endDate: ld.endDate || event.endDate,
    };
  } catch {
    return { ...event, location: { "@type": "Place", name: event.venue } };
  } finally {
    clearTimeout(timer);
  }
}

function pageUrl(slug) {
  return `${SITE}/events/${slug}.html`;
}

function localPath(slug) {
  return `events/${slug}.html`;
}

function metaDescription(event, when, where, from) {
  const place = where.line.includes("London") ? `${where.place}, London` : where.place;
  const price = from == null ? "" : ` From ${money(from, event.currencySymbol)}.`;
  const text = `Buy ${event.title} tickets. ${when.date} at ${place}.${price}`;
  if (text.length <= 160) return text;
  return `Buy ${event.title} tickets.${price}`;
}

function eventSchema(event, when, where) {
  const tickets = activeTickets(event);
  const offers = tickets.map((ticket) => ({
    "@type": "Offer",
    name: ticket.name,
    price: Number(ticket.price).toFixed(2),
    priceCurrency: event.currency || "GBP",
    availability: availability(event, ticket),
    url: event.eventUrl,
    description: offerDetail(ticket, event),
    seller: {
      "@type": "Organization",
      name: "CHEER Organisation Ltd",
      url: `${SITE}/`,
    },
  }));
  const acts = supportingActs(event);
  const description = [
    `Official tickets for ${event.title}, presented by CHEER Organisation Ltd with My Band Sabula.`,
    `${when.label} at ${where.line}.`,
    acts.length ? `Live music with My Band Sabula, then ${listJoin(acts)}.` : "Live music with My Band Sabula.",
    event.formattedFee ? `A ${event.formattedFee} booking fee is added at checkout.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    "@type": "MusicEvent",
    "@id": `${pageUrl(event.slug)}#event`,
    name: event.title,
    description,
    url: pageUrl(event.slug),
    image: [eventImage(event)],
    startDate: event.startDate,
    endDate: event.endDate,
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    eventStatus: "https://schema.org/EventScheduled",
    inLanguage: "en-GB",
    isAccessibleForFree: false,
    typicalAgeRange: undefined,
    maximumAttendeeCapacity: event.totalCapacity || undefined,
    location: event.location || { "@type": "Place", name: event.venue },
    performer: performers(event),
    organizer: {
      "@type": "Organization",
      "@id": `${SITE}/#organization`,
      name: "CHEER Organisation Ltd",
      url: `${SITE}/`,
      email: "hello@cheerorganisationltd.com",
    },
    offers,
  };
}

function cleanSchema(value) {
  if (Array.isArray(value)) return value.map(cleanSchema);
  if (value && typeof value === "object") {
    const next = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined || item === null || item === "") continue;
      next[key] = cleanSchema(item);
    }
    return next;
  }
  return value;
}

function detailPage(event, when, where) {
  const url = pageUrl(event.slug);
  const from = lowestPrice(event);
  const title = `${event.title} tickets | CHEER`;
  const description = metaDescription(event, when, where, from);
  const image = eventImage(event);
  const acts = supportingActs(event);
  const prices = priceLines(event);
  const mapQuery = encodeURIComponent(where.line);
  const crumbs = {
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: `${SITE}/` },
      { "@type": "ListItem", position: 2, name: "Tickets", item: `${SITE}/events.html` },
      { "@type": "ListItem", position: 3, name: event.title, item: url },
    ],
  };
  const graph = cleanSchema({
    "@context": "https://schema.org",
    "@graph": [crumbs, cleanSchema(eventSchema(event, when, where))],
  });
  const priceItems = prices.map((line) => `<li>${esc(line)}</li>`).join("");
  const night = acts.length
    ? `My Band Sabula play live, then ${listJoin(acts)} carry the night on.`
    : "My Band Sabula play live.";
  const fee = event.formattedFee || "£2.00";
  const capacity = event.totalCapacity
    ? ` This listing is for up to ${event.totalCapacity} guests.`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <!-- generated by scripts/sync-events.mjs -->
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1">
  <link rel="canonical" href="${esc(url)}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="CHEER Organisation Ltd">
  <meta property="og:locale" content="en_GB">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${esc(url)}">
  <meta property="og:image" content="${esc(image)}">
  <meta property="og:image:alt" content="${esc(event.title)}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(description)}">
  <meta name="twitter:image" content="${esc(image)}">
  <meta name="theme-color" content="#000000">
  <link rel="icon" href="/assets/cheer-logo-trans-bkg-fav.png?v=2" type="image/png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="preconnect" href="https://urnextevent.com">
  <link rel="preload" as="image" href="${esc(image)}">
  <link href="https://fonts.googleapis.com/css2?family=Cinzel:wght@500;700&family=Source+Sans+3:wght@400;600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/css/styles.css?v=38">
  ${jsonScript(graph)}
</head>
<body>
  <a class="skip" href="#main">Skip to content</a>
  <header class="site-header">
    <div class="wrap header-inner">
      <a class="brand" href="/" aria-label="CHEER home">
        <img class="brand-logo" src="/assets/cheer-logo-trans-bkg.png?v=1" alt="CHEER Organisation Ltd" width="628" height="585">
      </a>
      <details class="nav-toggle">
        <summary>Menu</summary>
        <nav class="site-nav" aria-label="Primary">
          <a href="/about.html">About</a>
          <a href="/sabula.html">My Band Sabula</a>
          <a href="/activities.html">Programmes</a>
          <a href="/events.html" aria-current="page">Tickets</a>
          <a href="/get-involved.html">Get involved</a>
          <a href="/contact.html">Contact</a>
        </nav>
      </details>
      <nav class="site-nav nav-desktop" aria-label="Primary">
        <a href="/about.html">About</a>
        <a href="/sabula.html">My Band Sabula</a>
        <a href="/activities.html">Programmes</a>
        <a href="/events.html" aria-current="page">Tickets</a>
        <a href="/contact.html">Contact</a>
      </nav>
      <a class="btn btn-donate btn-donate-desktop" href="/get-involved.html">Get involved</a>
    </div>
  </header>

  <main id="main">
    <section class="page-banner">
      <img src="${esc(image)}" alt="${esc(event.title)}">
      <div class="wrap">
        <p class="eyebrow">${esc(when.date)}</p>
        <h1>${esc(event.title)} tickets</h1>
      </div>
    </section>
    <div class="wrap">
      <section class="section">
        <nav class="crumbs" aria-label="Breadcrumb">
          <ol>
            <li><a href="/">Home</a></li>
            <li><a href="/events.html">Tickets</a></li>
            <li aria-current="page">${esc(event.title)}</li>
          </ol>
        </nav>
        <p class="lede">Official tickets for ${esc(event.title)}, presented by CHEER Organisation Ltd. ${esc(when.label)} at ${esc(where.line)}.</p>
        <ul class="ticket-facts">
          <li><strong>When</strong> ${esc(when.label)}</li>
          <li><strong>Where</strong> ${esc(where.line)}</li>
          <li><strong>Tickets</strong> ${esc(prices.join(". ") || "See the selector below")}</li>
          <li><strong>Booking fee</strong> ${esc(fee)} added at checkout. The ticket price goes to CHEER.</li>
        </ul>
        <p class="ticket-actions"><a class="btn" href="#tickets">Buy tickets</a> <a class="text-link" href="${esc(event.eventUrl)}">Open secure checkout</a></p>
        <h2>The night</h2>
        <p>${esc(night)} ${esc(event.title)} is a ticketed concert. Workshops, school visits and care-home sessions are often free and are not sold on this page.</p>
        <p>You can buy a single seat, or a table where one payment covers the group and one QR code admits everyone on that table. No account is required. Payment is by card, and the confirmation email is the ticket you show at the door.${esc(capacity)}</p>
        <h2>About My Band Sabula</h2>
        <p>My Band Sabula is CHEER’s community arts project: live performance, mentoring and outreach for people of all ages. Ticket sales for public concerts help that work continue. Read more <a href="/sabula.html">about the band</a> or the wider <a href="/activities.html">programmes</a>.</p>
        <h2 id="tickets">Choose your tickets</h2>
        <div
          class="une-embed"
          data-une-event="${esc(event.slug)}"
          data-une-heading="Now booking"
          data-une-layout="split"
          data-une-theme="dark"
        ></div>
        <p class="note">If the selector does not load, <a href="${esc(event.eventUrl)}">buy tickets on the checkout page</a>. Questions about access or the night itself: <a href="mailto:hello@cheerorganisationltd.com">hello@cheerorganisationltd.com</a> or <a href="tel:+442037332390">020 3733 2390</a>.</p>
        <h2>Getting there</h2>
        <p>${esc(event.title)} is at ${esc(where.line)}. <a href="https://www.google.com/maps/search/?api=1&amp;query=${mapQuery}">Get directions</a>.</p>
        <h2>Questions</h2>
        <div class="faq">
          <details>
            <summary>How much are ${esc(event.title)} tickets?</summary>
            <p>${esc(prices.join(". ") || "Prices are shown in the ticket selector")}. A ${esc(fee)} booking fee is added when you pay.</p>
          </details>
          <details>
            <summary>When and where is the concert?</summary>
            <p>${esc(when.label)}. The venue is ${esc(where.line)}.</p>
          </details>
          <details>
            <summary>How do I get my ticket?</summary>
            <p>Pay on this page with a card. You do not need an account. The confirmation email contains the QR code for the door. A table ticket uses one QR code for the whole group.</p>
          </details>
          <details>
            <summary>Who is playing?</summary>
            <p>${esc(night)}</p>
          </details>
        </div>
      </section>
    </div>
  </main>

  <footer class="site-footer">
    <div class="wrap">
    <div class="footer-grid">
      <div>
        <h2>Safeguarding</h2>
        <p data-cms="settings.safeguarding">We aim to create safe, inclusive spaces. A full safeguarding policy will be published here when the charity confirms it.</p>
      </div>
      <div>
        <h2>Organisation</h2>
        <p data-cms="settings.charity">CHEER Organisation Ltd. Charity registration details TBC.</p>
      </div>
      <div>
        <h2>Contact us</h2>
        <p data-cms="settings.contactHtml">Email: <a href="mailto:hello@cheerorganisationltd.com">hello@cheerorganisationltd.com</a><br>Phone: <a href="tel:+442037332390">020 3733 2390</a>, <a href="tel:+447405992600">+44 (0)74 0599 2600</a><br><a href="/contact.html">Contact page</a></p>
      </div>
      <div>
        <h2>Follow us</h2>
        <p data-cms="settings.social">Facebook, Instagram, YouTube, and LinkedIn — TBC.</p>
        <p><a href="/events.html">Buy concert tickets</a></p>
      </div>
    </div>
    <p class="legal-links"><a href="/terms.html">Terms and conditions</a> &middot; <a href="/privacy.html">Privacy policy</a></p>
    <p class="copyright">CHEER Organisation Ltd. Community, Health, Educational entertainment &amp; Empowerment for Resilience.</p>
    <p class="credit">Designed, built and maintained by <a href="https://paradigmstudio.net" target="_blank" rel="noopener noreferrer">ParadigmStudio.net</a></p>
    </div>
  </footer>
  <script src="https://urnextevent.com/embed.js" defer></script>
  <script src="/js/une-theme.js?v=3" defer></script>
  <script src="/js/cms-content.js?v=1" defer></script>
  <script src="/js/privacy-notice.js?v=1" defer></script>
</body>
</html>
`;
}

function hubListing(events) {
  if (!events.length) {
    return `<p class="ticket-empty">No ticketed concerts are on sale right now. New My Band Sabula dates will be posted here. For community sessions, <a href="/contact.html">get in touch</a>.</p>`;
  }
  const cards = events
    .map((event) => {
      const when = formatWhen(event);
      const where = addressLines(event.location);
      const from = lowestPrice(event);
      const prices = priceLines(event);
      const fromText = from == null ? "" : ` Tickets from ${money(from, event.currencySymbol)}.`;
      return `<article class="card ticket-summary" id="${esc(event.slug)}">
          <p class="eyebrow">${esc(when.date)}</p>
          <h2><a href="/events/${esc(event.slug)}.html">${esc(event.title)}</a></h2>
          <p>${esc(when.range)} at ${esc(where.line)}.${esc(fromText)}</p>
          <ul>
            ${prices.map((line) => `<li>${esc(line)}</li>`).join("")}
          </ul>
          <p class="ticket-actions"><a class="btn" href="/events/${esc(event.slug)}.html#tickets">Buy tickets</a></p>
        </article>`;
    })
    .join("\n");
  return `<div class="ticket-list">\n${cards}\n</div>`;
}

function hubMeta(events) {
  const first = events[0];
  const image = eventImage(first);
  let title = "My Band Sabula Tickets | CHEER Concerts in London";
  let description =
    "Official tickets for My Band Sabula and CHEER concerts in London. When a show is on sale, book a seat or a table here. Community sessions are often free.";
  if (first) {
    const when = formatWhen(first);
    const where = addressLines(first.location);
    const from = lowestPrice(first);
    title = `Buy ${first.title} tickets | CHEER`;
    description = metaDescription(first, when, where, from);
  }
  const alt = first ? first.title : "My Band Sabula performing live";
  return `<title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:image" content="${esc(image)}">
  <meta property="og:image:alt" content="${esc(alt)}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(description)}">
  <meta name="twitter:image" content="${esc(image)}">`;
}

function hubJson(events) {
  const list = {
    "@type": "ItemList",
    name: "My Band Sabula concert tickets",
    numberOfItems: events.length,
    itemListElement: events.map((event, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: event.title,
      url: pageUrl(event.slug),
    })),
  };
  const graph = [
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: `${SITE}/` },
        { "@type": "ListItem", position: 2, name: "Tickets", item: `${SITE}/events.html` },
      ],
    },
    {
      "@type": "WebPage",
      "@id": `${SITE}/events.html`,
      url: `${SITE}/events.html`,
      name: "Buy My Band Sabula tickets",
      isPartOf: { "@id": `${SITE}/#website` },
      about: { "@id": `${SITE}/sabula.html#group` },
      mainEntity: events.length ? { "@id": `${SITE}/events.html#on-sale` } : undefined,
    },
  ];
  if (events.length) {
    list["@id"] = `${SITE}/events.html#on-sale`;
    graph.push(list);
  }
  return jsonScript(cleanSchema({ "@context": "https://schema.org", "@graph": graph.map(cleanSchema) }));
}

function featureInner(event) {
  if (!event) {
    return `<p class="eyebrow">Next event</p>
            <h2>See what's on</h2>
            <p>Buy tickets for upcoming My Band Sabula concerts here. Community sessions are often free and listed separately.</p>`;
  }
  const when = formatWhen(event);
  const where = addressLines(event.location);
  const from = lowestPrice(event);
  const price = from == null ? "" : ` Tickets from ${money(from, event.currencySymbol)}.`;
  return `<p class="eyebrow">On sale now</p>
            <h2>${esc(event.title)}</h2>
            <p>${esc(when.date)}, ${esc(when.startTime)} at ${esc(where.place)}.${esc(price)}</p>`;
}

function sabulaInner(event) {
  if (!event) {
    return `<p class="eyebrow">Tickets</p>
          <h2>Concert tickets</h2>
          <p>Ticketed My Band Sabula performances are listed on the tickets page. Outreach in schools, care homes and community centres is often free.</p>
          <p><a class="btn" href="/events.html">See tickets</a></p>`;
  }
  const when = formatWhen(event);
  const where = addressLines(event.location);
  const from = lowestPrice(event);
  const price = from == null ? "" : ` Tickets from ${money(from, event.currencySymbol)}.`;
  return `<p class="eyebrow">On sale</p>
          <h2>${esc(event.title)}</h2>
          <p>${esc(when.label)} at ${esc(where.place)}.${esc(price)}</p>
          <p><a class="btn" href="/events/${esc(event.slug)}.html#tickets">Buy tickets</a></p>`;
}

function activitiesInner(event) {
  if (!event) {
    return `Concerts and other ticketed events are sold on our <a href="/events.html">tickets page</a>. Many community activities are free to attend and will not appear there.`;
  }
  const when = formatWhen(event);
  const where = addressLines(event.location);
  const from = lowestPrice(event);
  const price = from == null ? "" : `, with tickets from ${money(from, event.currencySymbol)}`;
  return `<a href="/events/${esc(event.slug)}.html">${esc(event.title)}</a> is on sale for ${esc(when.date)} at ${esc(where.place)}${esc(price)}. Other ticketed concerts are on the <a href="/events.html">tickets page</a>. Many community activities are free to attend and will not appear there.`;
}

function sitemap(eventPages) {
  const today = new Date().toISOString().slice(0, 10);
  const staticPages = [
    ["/", "weekly", "1.0"],
    ["/events.html", "daily", "0.9"],
    ["/sabula.html", "weekly", "0.8"],
    ["/activities.html", "monthly", "0.6"],
    ["/about.html", "monthly", "0.5"],
    ["/get-involved.html", "monthly", "0.5"],
    ["/contact.html", "yearly", "0.4"],
    ["/terms.html", "yearly", "0.2"],
    ["/privacy.html", "yearly", "0.2"],
  ];
  const urls = [
    ...staticPages.map(([path, freq, priority]) => ({ path, freq, priority })),
    ...eventPages.map((path) => ({ path: `/${path}`, freq: "daily", priority: "0.9" })),
  ];
  const body = urls
    .map(
      (url) => `  <url>
    <loc>${SITE}${url.path}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>${url.freq}</changefreq>
    <priority>${url.priority}</priority>
  </url>`
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${body}
</urlset>
`;
}

function assertJsonLd(html, label) {
  const pattern = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  let match = pattern.exec(html);
  let count = 0;
  while (match) {
    JSON.parse(match[1]);
    count += 1;
    match = pattern.exec(html);
  }
  if (!count) throw new Error(`No structured data written for ${label}`);
}

async function main() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let payload;
  try {
    const response = await fetch(API, { signal: controller.signal });
    if (!response.ok) throw new Error(`UrNextEvent returned ${response.status}`);
    payload = await response.json();
  } catch (error) {
    console.error("Could not reach UrNextEvent. Existing ticket pages were left unchanged.");
    console.error(error.message);
    process.exit(1);
  } finally {
    clearTimeout(timer);
  }

  const upcoming = (payload.events || []).filter((event) => {
    if (!event?.slug || !/^[a-z0-9-]+$/.test(event.slug)) return false;
    if (!event.endDate) return true;
    return new Date(event.endDate).getTime() > Date.now();
  });
  const events = await Promise.all(upcoming.map(enrich));

  const previous = existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, "utf8")).pages || []
    : [];
  const nextPages = events.map((event) => localPath(event.slug));

  for (const event of events) {
    const when = formatWhen(event);
    const where = addressLines(event.location);
    const html = detailPage(event, when, where);
    assertJsonLd(html, event.slug);
    const abs = join(root, localPath(event.slug));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, html);
  }

  for (const rel of previous) {
    if (nextPages.includes(rel)) continue;
    if (!/^events\/[a-z0-9-]+\.html$/.test(rel)) continue;
    const abs = join(root, rel);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, "utf8");
    if (text.includes("generated by scripts/sync-events.mjs")) unlinkSync(abs);
  }

  const eventsPath = join(root, "events.html");
  let eventsHtml = readFileSync(eventsPath, "utf8");
  eventsHtml = replaceMarked(eventsHtml, "seo-hub-meta", hubMeta(events));
  eventsHtml = replaceMarked(eventsHtml, "seo-hub-json", hubJson(events));
  eventsHtml = replaceMarked(eventsHtml, "seo-hub-list", hubListing(events));
  assertJsonLd(eventsHtml, "events.html");
  writeFileSync(eventsPath, eventsHtml);

  const first = events[0];
  const indexPath = join(root, "index.html");
  let indexHtml = readFileSync(indexPath, "utf8");
  indexHtml = replaceMarked(indexHtml, "seo-feature", featureInner(first));
  const featureHref = first ? `/events/${first.slug}.html` : "/events.html";
  const featureImage = eventImage(first);
  const featureAlt = first?.title || "My Band Sabula performing live";
  indexHtml = indexHtml.replace(
    /(<a class="feature-card" href=")[^"]*(" data-cms="home\.featureEvents">\s*<img src=")[^"]*(" alt=")[^"]*(")/,
    (_, a, b, c, d) => `${a}${featureHref}${b}${featureImage}${c}${esc(featureAlt)}${d}`
  );
  writeFileSync(indexPath, indexHtml);

  const sabulaPath = join(root, "sabula.html");
  writeFileSync(sabulaPath, replaceMarked(readFileSync(sabulaPath, "utf8"), "seo-sabula", sabulaInner(first)));

  const activitiesPath = join(root, "activities.html");
  writeFileSync(
    activitiesPath,
    replaceMarked(readFileSync(activitiesPath, "utf8"), "seo-activities", activitiesInner(first))
  );

  writeFileSync(join(root, "sitemap.xml"), sitemap(nextPages));
  writeFileSync(
    manifestPath,
    JSON.stringify({ syncedAt: new Date().toISOString(), pages: nextPages }, null, 2) + "\n"
  );

  if (!events.length) {
    console.log("No upcoming ticketed events. Listing pages now say nothing is on sale.");
    return;
  }
  for (const event of events) {
    const from = lowestPrice(event);
    console.log(`${event.title} → /events/${event.slug}.html (from ${money(from, event.currencySymbol)})`);
  }
}

function offerDetail(ticket, event) {
  const detail = String(ticket.description || ticket.name).replace(/\.+\s*$/, "");
  if (!event.formattedFee) return detail;
  return `${detail}. Plus a ${event.formattedFee} booking fee at checkout.`;
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
