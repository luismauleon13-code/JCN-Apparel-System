
(() => {

  const $ = id => document.getElementById(id);

  const form = $("userRegisterForm");

  if (!form) return;

  const PSGC_API = "https://psgc.gitlab.io/api";

  const isLocal = ["localhost", "127.0.0.1"]
    .includes(window.location.hostname);

  const API_ROOT =
    isLocal && window.location.port === "5500"
      ? "http://localhost:5000/api"
      : "/api";


  /* =========================================
     ELEMENTS
  ========================================= */

  const region = $("registerRegion");
  const province = $("registerProvince");
  const city = $("registerCity");
  const barangay = $("registerBarangay");
  const houseStreet = $("registerHouseStreet");

  const preview = $("registerAddressPreview");
  const addressMessage = $("registerAddressMessage");
  const retryButton = $("retryRegisterAddress");

  const terms = $("registerAcceptTerms");
  const privacy = $("registerAcceptPrivacy");

  const submit = $("registerSubmitBtn");

  let policiesReady = false;
  let addressLoading = false;
  let requestVersion = 0;
  let retryAction = null;


  /* =========================================
     HELPERS
  ========================================= */

  function showMessage(element, message, error = false) {

    if (!element) return;

    element.textContent = message;

    element.classList.toggle(
      "text-danger",
      error
    );

  }


  function selectedName(select) {

    if (!select.value) return "";

    return select.options[select.selectedIndex]
      ?.textContent.trim() || "";

  }


  function updateSubmit() {

    submit.disabled = !(
      policiesReady &&
      !addressLoading &&
      region.value &&
      province.value &&
      city.value &&
      barangay.value &&
      houseStreet.value.trim() &&
      terms.checked &&
      privacy.checked
    );

  }


  function resetSelect(select, placeholder) {

    select.replaceChildren();

    const option = new Option(
      placeholder,
      ""
    );

    option.disabled = true;
    option.selected = true;

    select.add(option);
    select.disabled = true;

  }


  function populate(select, items, placeholder) {

    resetSelect(select, placeholder);

    const sorted = [...items].sort((a, b) =>
      a.name.localeCompare(b.name)
    );

    sorted.forEach(item => {

      select.add(
        new Option(
          item.name,
          item.code
        )
      );

    });

    select.disabled = false;

  }


  async function fetchJSON(url) {

    const controller = new AbortController();

    const timeout = setTimeout(
      () => controller.abort(),
      15000
    );

    try {

      const response = await fetch(url, {
        signal: controller.signal,
        cache: "no-store"
      });

      if (!response.ok) {

        throw new Error(
          `Request failed (${response.status})`
        );

      }

      return await response.json();

    } finally {

      clearTimeout(timeout);

    }

  }


  async function getLocations(endpoint) {

    const data = await fetchJSON(
      `${PSGC_API}/${endpoint}/`
    );

    if (!Array.isArray(data)) {

      throw new Error("Invalid address data.");

    }

    return data;

  }


  /* =========================================
     ADDRESS LOADING STATUS
  ========================================= */

  async function loadAddress(action, message) {

    const version = ++requestVersion;

    addressLoading = true;

    retryButton.hidden = true;

    showMessage(addressMessage, message);

    updateSubmit();

    try {

      await action(version);

      if (version !== requestVersion) return;

      showMessage(addressMessage, "");

      retryAction = null;

    } catch (error) {

      if (version !== requestVersion) return;

      console.error(
        "ADDRESS API ERROR:",
        error
      );

      showMessage(
        addressMessage,
        "Unable to load addresses. Please try again.",
        true
      );

      retryAction = () =>
        loadAddress(action, message);

      retryButton.hidden = false;

    } finally {

      if (version === requestVersion) {

        addressLoading = false;

        updateAddressPreview();
        updateSubmit();

      }

    }

  }


  /* =========================================
     LOAD REGIONS
  ========================================= */

  function loadRegions() {

    resetSelect(region, "Loading regions...");
    resetSelect(province, "Select region first");
    resetSelect(city, "Select province first");
    resetSelect(barangay, "Select city first");

    return loadAddress(async version => {

      const regions = await getLocations(
        "regions"
      );

      if (version !== requestVersion) return;

      populate(
        region,
        regions,
        "Select region"
      );

    }, "Loading Philippine regions...");

  }


  /* =========================================
     LOAD PROVINCES
  ========================================= */

  region.addEventListener("change", () => {

    const regionCode = region.value;

    resetSelect(
      province,
      "Loading provinces..."
    );

    resetSelect(
      city,
      "Select province first"
    );

    resetSelect(
      barangay,
      "Select city first"
    );

    loadAddress(async version => {

      const provinces = await getLocations(
        `regions/${regionCode}/provinces`
      );

      if (version !== requestVersion) return;

      const options = [...provinces];

      options.push({

        code: "independent",

        name: provinces.length
          ? "Independent City / No Province"
          : selectedName(region)

      });

      populate(
        province,
        options,
        "Select province or area"
      );

      if (!provinces.length) {

        province.value = "independent";

        province.dispatchEvent(
          new Event("change")
        );

      }

    }, "Loading provinces...");

  });


  /* =========================================
     LOAD CITIES AND MUNICIPALITIES
  ========================================= */

  province.addEventListener("change", () => {

    const regionCode = region.value;
    const provinceCode = province.value;

    resetSelect(
      city,
      "Loading cities and municipalities..."
    );

    resetSelect(
      barangay,
      "Select city first"
    );

    loadAddress(async version => {

      let cities = [];

      if (provinceCode === "independent") {

        const [regionalCities, provinces] =
          await Promise.all([

            getLocations(
              `regions/${regionCode}/cities-municipalities`
            ),

            getLocations(
              `regions/${regionCode}/provinces`
            )

          ]);

        const provincialLists =
          await Promise.all(

            provinces.map(item =>
              getLocations(
                `provinces/${item.code}/cities-municipalities`
              )
            )

          );

        const provincialCodes = new Set(
          provincialLists.flat()
            .map(item => item.code)
        );

        cities = regionalCities.filter(
          item => !provincialCodes.has(item.code)
        );

      } else {

        cities = await getLocations(
          `provinces/${provinceCode}/cities-municipalities`
        );

      }

      if (version !== requestVersion) return;

      populate(
        city,
        cities,
        "Select city or municipality"
      );

      if (!cities.length) {

        throw new Error(
          "No cities found for this area."
        );

      }

    }, "Loading cities and municipalities...");

  });


  /* =========================================
     LOAD BARANGAYS
  ========================================= */

  city.addEventListener("change", () => {

    const cityCode = city.value;

    resetSelect(
      barangay,
      "Loading barangays..."
    );

    loadAddress(async version => {

      const barangays = await getLocations(
        `cities-municipalities/${cityCode}/barangays`
      );

      if (version !== requestVersion) return;

      populate(
        barangay,
        barangays,
        "Select barangay"
      );

    }, "Loading barangays...");

  });


  /* =========================================
     COMPLETE ADDRESS PREVIEW
  ========================================= */

  function updateAddressPreview() {

    const parts = [

      houseStreet.value.trim(),

      selectedName(barangay),

      selectedName(city),

      province.value === "independent"
        ? ""
        : selectedName(province),

      selectedName(region)

    ].filter(Boolean);

    preview.textContent = parts.length

      ? [...parts, "Philippines"].join(", ")

      : "Your complete delivery address will appear here.";

    updateSubmit();

  }


  barangay.addEventListener(
    "change",
    updateAddressPreview
  );

  houseStreet.addEventListener(
    "input",
    updateAddressPreview
  );

  retryButton.addEventListener("click", () => {

    if (retryAction) retryAction();

  });


  /* =========================================
     TERMS AND PRIVACY MODALS
  ========================================= */

  const policyConfig = [

    {
      open: "registerOpenTerms",
      modal: "registerTermsModal",
      content: "registerTermsContent",
      agree: "registerAgreeTerms",
      checkbox: terms,
      field: "terms_conditions"
    },

    {
      open: "registerOpenPrivacy",
      modal: "registerPrivacyModal",
      content: "registerPrivacyContent",
      agree: "registerAgreePrivacy",
      checkbox: privacy,
      field: "privacy_policy"
    }

  ];


  policyConfig.forEach(config => {

    const modal = $(config.modal);

    $(config.open).addEventListener(
      "click",
      () => {

        modal.showModal();

      }
    );

    $(config.agree).addEventListener(
      "click",
      () => {

        if (!policiesReady) return;

        config.checkbox.checked = true;

        modal.close();

        updateSubmit();

      }
    );

    config.checkbox.addEventListener(
      "change",
      updateSubmit
    );

    modal.addEventListener("click", event => {

      if (event.target === modal) {

        modal.close();

      }

    });

  });


  document.querySelectorAll("[data-close-policy]")
    .forEach(button => {

      button.addEventListener("click", () => {

        $(button.dataset.closePolicy)?.close();

      });

    });


  /* =========================================
     LOAD SHOP POLICIES
  ========================================= */

  async function loadPolicies() {

    const message = $("registerPolicyMessage");

    policiesReady = false;

    terms.disabled = true;
    privacy.disabled = true;

    updateSubmit();

    try {

      const result = await fetchJSON(
        `${API_ROOT}/public/shop-info`
      );

      if (!result.success || !result.data) {

        throw new Error(
          "Shop information is unavailable."
        );

      }

      const data = result.data;

      if (
        !String(data.terms_conditions || "").trim() ||
        !String(data.privacy_policy || "").trim()
      ) {

        throw new Error(
          "Shop policies have not been published."
        );

      }

      policyConfig.forEach(config => {

        $(config.content).textContent =
          data[config.field];

        $(config.agree).disabled = false;

        config.checkbox.disabled = false;

      });

      policiesReady = true;

      showMessage(message, "");

    } catch (error) {

      policyConfig.forEach(config => {

        $(config.content).textContent =
          "This policy is currently unavailable.";

        $(config.agree).disabled = true;

      });

      showMessage(
        message,
        "Unable to load shop policies. Please refresh or contact the shop.",
        true
      );

    } finally {

      updateSubmit();

    }

  }


  /* =========================================
     REGISTRATION SUBMIT PROTECTION
  ========================================= */

  form.addEventListener("submit", event => {

    if (
      !policiesReady ||
      addressLoading ||
      !region.value ||
      !province.value ||
      !city.value ||
      !barangay.value ||
      !houseStreet.value.trim() ||
      !terms.checked ||
      !privacy.checked
    ) {

      event.preventDefault();
      event.stopImmediatePropagation();

      showMessage(
        $("userRegisterMessage"),
        "Complete your address and accept the shop policies.",
        true
      );

    }

  }, true);


  /* =========================================
     INITIALIZATION
  ========================================= */

  loadRegions();
  loadPolicies();
  updateAddressPreview();

})();
