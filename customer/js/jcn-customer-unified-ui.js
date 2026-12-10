const JCN_SHARED_ICONS = {"home":"<path d=\"m3 11 9-8 9 8v10h-7v-7h-4v7H3z\"/>","shirt":"<path d=\"m7 3-5 5 4 4 2-2v11h8V10l2 2 4-4-5-5-3 2h-4z\"/>","palette":"<path d=\"M12 2a10 10 0 1 0 0 20h2a2.5 2.5 0 0 0 2-2.5c0-1.5-1-2.5-1-3.5 0-1.4 1-2 2-2h2a3 3 0 0 0 3-3A10 10 0 0 0 12 2z\"/>\r\n      <circle cx=\"7\" cy=\"10\" r=\"1\" fill=\"#121418\"/>\r\n      <circle cx=\"11\" cy=\"6\" r=\"1\" fill=\"#121418\"/>\r\n      <circle cx=\"17\" cy=\"9\" r=\"1\" fill=\"#121418\"/>","bell":"<path d=\"M5 18h14l-2-3V10a5 5 0 0 0-10 0v5zM10 21h4\"/>","cart":"<path d=\"M3 4h2l2 12h12l3-9H6M9 21h1m8 0h1\"/>","bag":"<rect x=\"3\" y=\"7\" width=\"18\" height=\"15\" rx=\"1\"/>\r\n      <path d=\"M9 9V6a3 3 0 0 1 6 0v3\"/>","user":"<circle cx=\"12\" cy=\"7\" r=\"4\"/>\r\n      <path d=\"M4 22v-3a8 8 0 0 1 16 0v3\"/>","logout":"<path d=\"M10 3H4v18h6M15 7l5 5-5 5m-10-5h15\"/>"};

(function () {

    function init() {
        const body = document.body;

        const sidebar = document.querySelector(
            "aside.app-nav, aside.sidebar"
        );

        if (!sidebar) return;

        const studio = sidebar.id === "appNav";
        const pinKey =
            "jcnExactStudioPhase13RefinedNavPinned";

        body.classList.add("jcn-customer-ui");
        document.documentElement.classList.add(
            "jcn-customer-ui"
        );

        sidebar.classList.add("jcn-unified-nav");

        function updateTheme() {
            let theme = document.documentElement
                .getAttribute("data-theme");

            if (!theme) {
                try {
                    theme = localStorage.getItem(
                        "jcnCustomerTheme"
                    );
                } catch {}
            }

            sidebar.dataset.navTheme =
                theme === "light" ? "light" : "dark";
        }

        updateTheme();

        new MutationObserver(updateTheme).observe(
            document.documentElement,
            {
                attributes: true,
                attributeFilter: ["data-theme"]
            }
        );

        const brand = sidebar.querySelector(
            ".brand-block, .brand"
        );

        if (brand) {
            brand.classList.add("jcn-brand-block");

            const oldLogo = brand.querySelector(
                ".brand-round, .logo"
            );

            if (oldLogo) {
                const logo = document.createElement("a");

                logo.className = oldLogo.className +
                    " jcn-brand-logo";

                logo.href = "dashboard.html";
                logo.title = "Go to Dashboard";
                logo.setAttribute(
                    "aria-label", "JCN Apparel Dashboard"
                );

                const image = document.createElement("img");

                image.src = "../../logo.png";
                image.alt = "JCN Apparel";

                logo.appendChild(image);
                oldLogo.replaceWith(logo);
            }

            const copy = studio
                ? brand.querySelector(".brand-copy")
                : brand.querySelector("h2")?.parentElement;

            copy?.classList.add("jcn-brand-copy");
        }

        function addIcon(element, name) {
            let svg = element.querySelector("svg");

            if (!svg) {
                svg = document.createElementNS(
                    "http://www.w3.org/2000/svg", "svg"
                );

                svg.setAttribute("viewBox", "0 0 24 24");
                svg.innerHTML = JCN_SHARED_ICONS[name];
                element.prepend(svg);
            }

            svg.classList.add("jcn-nav-icon");
            svg.setAttribute("aria-hidden", "true");

            if (name === "logout") {
                svg.classList.add("jcn-logout-icon");
            }
        }

        function addLabel(element, label) {
            let span = Array.from(element.children)
                .find(child =>
                    child.tagName === "SPAN" &&
                    !child.classList.contains("sidebar-count") &&
                    !child.classList.contains("cart-count")
                );

            if (!span) {
                for (const node of [...element.childNodes]) {
                    if (node.nodeType === 3) node.remove();
                }

                span = document.createElement("span");
                span.textContent = label;

                const badge = element.querySelector(
                    ".sidebar-count, .cart-count"
                );

                element.insertBefore(span, badge || null);
            }

            span.classList.add("jcn-nav-label");
        }

        const nav = sidebar.querySelector("nav");
        const routes = [
            ["dashboard.html", "home", "Home"],
            ["customer-shop.html", "shirt", "Shop Products"],
            ["jcn-customize-v2-phase1.html", "palette", "Customization"],
            ["customer-notifications.html", "bell", "Notifications"],
            ["customer-cart.html", "cart", "Cart"],
            ["customer-orders.html", "bag", "Orders"],
            ["customer-profile.html", "user", "Profile"]
        ];

        let current = location.pathname.split("/").pop();

        if (current === "customer-checkout.html") {
            current = "customer-cart.html";
        }

        nav?.querySelectorAll("a").forEach(link => {
            const href = link.getAttribute("href");

            const route = href === "#workspace" && studio
                ? routes[2]
                : routes.find(r => href === r[0]);

            if (!route) return;

            link.classList.add("jcn-nav-item");
            link.title = route[2];

            link.setAttribute("aria-label", route[2]);

            addIcon(link, route[1]);
            addLabel(link, route[2]);

            const active = current === route[0];

            link.classList.toggle("active", active);

            if (active) {
                link.setAttribute("aria-current", "page");
            } else {
                link.removeAttribute("aria-current");
            }
        });

        const logout = sidebar.querySelector(
            "#studioLogout, #customerLogoutBtn"
        );

        if (logout) {
            logout.classList.add("jcn-logout");
            logout.setAttribute("aria-label", "Logout");

            addIcon(logout, "logout");
            addLabel(logout, "Logout");
        }

        // Studio already has working hover/pin handling.
        // Preserve it instead of attaching duplicate events.
        if (studio) {
            sidebar.querySelector("#navToggle")
                ?.classList.add("jcn-nav-toggle");
            return;
        }

        const toggle = document.createElement("button");

        toggle.type = "button";
        toggle.className =
            "jcn-nav-toggle jcn-extra-nav-toggle";

        brand?.appendChild(toggle);

        let pinned = false;

        try {
            pinned = localStorage.getItem(pinKey) === "1";
        } catch {}

        function sync() {
            body.classList.toggle("nav-pinned", pinned);
            body.classList.toggle("nav-collapsed", !pinned);

            if (pinned) {
                body.classList.remove("nav-hover-expanded");
            }

            toggle.textContent = pinned ? "?" : "?";
            toggle.title = pinned
                ? "Collapse sidebar"
                : "Pin sidebar open";

            toggle.setAttribute(
                "aria-label", toggle.title
            );

            toggle.setAttribute(
                "aria-pressed", String(pinned)
            );
        }

        function expand() {
            if (!pinned &&
                matchMedia("(min-width: 1025px)").matches) {
                body.classList.add("nav-hover-expanded");
            }
        }

        function collapse() {
            if (!pinned &&
                !sidebar.matches(":hover") &&
                !sidebar.contains(document.activeElement)) {
                body.classList.remove("nav-hover-expanded");
            }
        }

        sidebar.addEventListener("pointerenter", event => {
            if (event.pointerType === "mouse") expand();
        });

        sidebar.addEventListener("pointerleave", collapse);
        sidebar.addEventListener("focusin", expand);

        sidebar.addEventListener("focusout", () => {
            setTimeout(collapse, 0);
        });

        sidebar.addEventListener("keydown", event => {
            if (event.key === "Escape" && !pinned) {
                body.classList.remove("nav-hover-expanded");
                document.activeElement?.blur();
            }
        });

        toggle.addEventListener("click", () => {
            pinned = !pinned;

            try {
                localStorage.setItem(
                    pinKey, pinned ? "1" : "0"
                );
            } catch {}

            sync();
        });

        sync();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }

})();
