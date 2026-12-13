(function () {
  var css =
    ".une.dark{--une-text:#f4efe4;--une-muted:#b8b09c;--une-border:rgb(201 168 76 / 0.28);--une-bg:#111;--une-card:#161616}" +
    ".card.split{display:grid!important;grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:stretch}" +
    ".card.split .img-col{position:relative!important;display:block!important;width:auto!important;max-width:none!important;min-height:0!important;padding:0!important;overflow:hidden!important;background:#111!important;align-self:stretch!important}" +
    ".card.split .img{position:absolute!important;inset:0!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;min-height:0!important;object-fit:cover!important;object-position:center center!important}" +
    ".btn{background:linear-gradient(165deg,#6e5420 0%,#c9a84c 18%,#f6ebb8 38%,#e8d48b 50%,#c9a84c 68%,#5c4618 100%)!important;color:#1a1408!important}" +
    ".btn:hover{filter:brightness(1.08)}" +
    ".btn.sold-out,.btn:disabled{background:#5c5c5c!important;color:#fff!important;filter:none}" +
    "@media (max-width:700px){.card.split{grid-template-columns:1fr}.card.split .img-col{height:22rem!important;min-height:22rem!important}}";

  var posters = {
    cmx3ubs5k00003uqdbaq9flnm: "/assets/boxing-day-poster.jpg",
  };

  function inject(host) {
    var root = host.shadowRoot;
    if (!root || root.querySelector("style[data-cheer-une]")) return;
    var style = document.createElement("style");
    style.setAttribute("data-cheer-une", "");
    style.textContent = css;
    root.appendChild(style);
  }

  function applyPoster(host) {
    var root = host.shadowRoot;
    if (!root) return;
    root.querySelectorAll("img").forEach(function (img) {
      var src = img.getAttribute("src") || "";
      Object.keys(posters).forEach(function (id) {
        if (src.indexOf("/api/events/" + id + "/") !== -1) img.setAttribute("src", posters[id]);
      });
    });
  }

  function watch(host) {
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      if (host.shadowRoot) {
        inject(host);
        applyPoster(host);
        new MutationObserver(function () {
          inject(host);
          applyPoster(host);
        }).observe(host.shadowRoot, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
        clearInterval(timer);
      }
      if (tries > 60) clearInterval(timer);
    }, 100);
  }

  document.querySelectorAll("[data-une-organiser], [data-une-event]").forEach(watch);
})();
