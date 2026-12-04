/* Site-specific behaviour (loaded after main.min.js, which provides jQuery). */
$(function () {
  // Light / dark theme. The inline head script already applied the initial theme;
  // this keeps the toggle in sync, remembers an explicit choice, and follows the
  // system setting until the visitor makes one.
  var root = document.documentElement;
  var $toggle = $("#theme-toggle");
  function syncToggle() {
    var dark = root.getAttribute("data-theme") === "dark";
    var label = dark ? "Switch to light theme" : "Switch to dark theme";
    $toggle.attr({ "aria-label": label, title: label, "aria-pressed": String(dark) });
  }
  function setTheme(t, remember) {
    root.setAttribute("data-theme", t);
    if (remember) { try { localStorage.setItem("theme", t); } catch (e) {} }
    syncToggle();
    $(document).trigger("themechange", [t]);
  }
  syncToggle();
  $toggle.on("click", function () {
    setTheme(root.getAttribute("data-theme") === "dark" ? "light" : "dark", true);
  });
  if (window.matchMedia) {
    var mq = window.matchMedia("(prefers-color-scheme: dark)");
    var onSystem = function (e) {
      var saved = null;
      try { saved = localStorage.getItem("theme"); } catch (err) {}
      if (saved !== "light" && saved !== "dark") setTheme(e.matches ? "dark" : "light", false);
    };
    if (mq.addEventListener) mq.addEventListener("change", onSystem); else if (mq.addListener) mq.addListener(onSystem);
  }

  // The theme's greedy navigation restores only one hidden item per resize event, so a
  // single large resize (rotating a tablet, maximising a window) leaves items stuck in
  // the overflow menu. Re-run it until the layout settles.
  if (typeof window.updateNav === "function") {
    var settleNav = function () {
      var $hidden = $("#site-nav .hidden-links");
      for (var i = 0; i < 12; i++) {
        var before = $hidden.children().length;
        if (!before) break;
        window.updateNav();
        if ($hidden.children().length === before) break;
      }
    };
    $(window).on("resize load", settleNav);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(settleNav);
  }

  // Close the mobile "Contact & links" dropdown when tapping anywhere else (the theme only toggles it from its button).
  $(document).on("click", function (e) {
    var $btn = $(".author__urls-wrapper button");
    if ($btn.hasClass("open") && !$(e.target).closest(".author__urls-wrapper").length) {
      $(".author__urls").fadeOut("fast"); $btn.removeClass("open");
    }
  });

  // "Show all / Show fewer" toggle for the news list and similar lists.
  $(".news__toggle").on("click", function () {
    var $btn = $(this);
    var $list = $($btn.data("target"));
    var expanded = $list.hasClass("is-expanded");
    $list.toggleClass("is-expanded", !expanded);
    $btn.text(expanded ? $btn.data("more") : $btn.data("less"));
    $btn.attr("aria-expanded", String(!expanded));
  });

  // Publication filter buttons (All / Journal / Conference / Preprint).
  $(".pub-filter").on("click", "button", function () {
    var type = $(this).data("type");
    $(this).addClass("is-active").siblings().removeClass("is-active");
    $(".pub").each(function () {
      var show = type === "all" || $(this).data("type") === type;
      $(this).toggle(show);
    });
    // hide year headings that have no visible publications
    $(".pub-year").each(function () {
      var $group = $(this).next(".pub-group");
      $(this).toggle($group.find(".pub:visible").length > 0);
    });
  });

  // BibTeX: the chip reveals the entry, the panel button copies it.
  $(document).on("click", ".pub__bib-toggle", function () {
    var $btn = $(this);
    var panel = document.getElementById($btn.attr("aria-controls"));
    if (!panel) return;
    var open = panel.hasAttribute("hidden");
    if (open) panel.removeAttribute("hidden"); else panel.setAttribute("hidden", "");
    $btn.attr("aria-expanded", String(open)).toggleClass("is-active", open);
  });

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = document.createElement("textarea");
      ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy") ? resolve() : reject(); } catch (e) { reject(e); }
      document.body.removeChild(ta);
    });
  }

  $(document).on("click", ".pub__bib-copy", function () {
    var $btn = $(this);
    var text = $btn.siblings("pre").text();
    copyText(text).then(function () {
      $btn.addClass("is-done").find("span").text("Copied");
      $btn.find("i").attr("class", "fas fa-check");
    }, function () {
      $btn.find("span").text("Select and copy");
    });
    clearTimeout($btn.data("t"));
    $btn.data("t", setTimeout(function () {
      $btn.removeClass("is-done").find("span").text("Copy");
      $btn.find("i").attr("class", "fas fa-copy");
    }, 1800));
  });
});
