/* =========================================================
   JCN CUSTOMER PROFILE - PHILIPPINE ADDRESS SELECTOR
   Same PSGC data source as Customer Registration
========================================================= */

(() => {

  const $ = id => document.getElementById(id);

  const form = $("profileForm");

  if (!form) return;

  const PSGC_API = "https://psgc.gitlab.io/api";

  const region = $("region");
  const province = $("province");
  const city = $("city");
  const barangay = $("barangay");
  const houseStreet = $("houseStreet");

  const preview = $("completeAddressPreview");
  const addressMessage = $("profileAddressMessage");
  const retryButton = $("retryProfileAddress");

  const submit = form.querySelector('[type="submit"]');

  let addressLoading = false;
  let requestVersion = 0;
  let retryAction = null;

  const locationCache = new Map();


  /* =========================================
     HELPERS
  ========================================= */

  function normalize(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function normalizeCity(value) {
    return normalize(value)
      .replace(/^city of\s+/, "")
      .replace(/^municipality of\s+/, "")
      .replace(/\s+city$/, "")
      .trim();
  }

  function selectedName(select) {
    if (!select?.value) return "";

    return select.options[select.selectedIndex]
      ?.textContent.trim() || "";
  }

  function showMessage(message, error = false) {
    if (!addressMessage) return;

    addressMessage.textContent = message;

    addressMessage.classList.toggle(
      "address-error",
      error
    );
  }

  function isComplete() {
    return Boolean(
      !addressLoading &&
      region.value &&
      province.value &&
      city.value &&
      barangay.value &&
      houseStreet.value.trim()
    );
  }

  function updateSubmit() {
    if (!submit) return;

    submit.disabled =
      !isComplete() ||
      form.dataset.profileSaving === "true" ||
      form.dataset.profileLoading === "true";
  }


  /* =========================================
     SELECT OPTIONS
  ========================================= */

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
        new Option(item.name, item.code)
      );
    });

    select.disabled = false;
  }

  function selectSavedOption(select, savedValue, normalizer = normalize) {
    const target = normalizer(savedValue);

    if (!target) return false;

    const option = [...select.options].find(item =>
      item.value &&
      (
        item.value === String(savedValue) ||
        normalizer(item.textContent) === target
      )
    );

    if (!option) return false;

    select.value = option.value;

    return true;
  }


  /* =========================================
     PSGC API
  ========================================= */

  async function getLocations(endpoint) {

    if (locationCache.has(endpoint)) {
      return locationCache.get(endpoint);
    }

    const controller = new AbortController();

    const timeout = setTimeout(
      () => controller.abort(),
      15000
    );

    try {

      const response = await fetch(
        `${PSGC_API}/${endpoint}/`,
        {
          signal: controller.signal,
          cache: "no-store"
        }
      );

      if (!response.ok) {
        throw new Error(
          `Address request failed (${response.status})`
        );
      }

      const data = await response.json();

      if (!Array.isArray(data)) {
        throw new Error("Invalid address data.");
      }

      locationCache.set(endpoint, data);

      return data;

    } finally {
      clearTimeout(timeout);
    }
  }


  /* =========================================
     ADDRESS LOADING
  ========================================= */

  async function loadAddress(action, message) {

    const version = ++requestVersion;

    addressLoading = true;

    if (retryButton) {
      retryButton.hidden = true;
    }

    showMessage(message);
    updateSubmit();

    try {

      await action(version);

      if (version !== requestVersion) {
        return false;
      }

      showMessage("");
      retryAction = null;

      return true;

    } catch (error) {

      if (version !== requestVersion) {
        return false;
      }

      console.error("PROFILE ADDRESS ERROR:", error);

      showMessage(
        "Unable to load addresses. Please try again.",
        true
      );

      retryAction = () =>
        loadAddress(action, message);

      if (retryButton) {
        retryButton.hidden = false;
      }

      return false;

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

  async function loadRegions(version) {

    resetSelect(region, "Loading regions...");
    resetSelect(province, "Select region first");
    resetSelect(city, "Select province first");
    resetSelect(barangay, "Select city first");

    const regions = await getLocations("regions");

    if (version !== requestVersion) return false;

    populate(
      region,
      regions,
      "Select region"
    );

    return true;
  }


  /* =========================================
     LOAD PROVINCES
  ========================================= */

  async function loadProvinces(version) {

    const regionCode = region.value;

    resetSelect(province, "Loading provinces...");
    resetSelect(city, "Select province first");
    resetSelect(barangay, "Select city first");

    if (!regionCode) return false;

    const provinces = await getLocations(
      `regions/${regionCode}/provinces`
    );

    if (version !== requestVersion) return false;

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
    }

    return true;
  }


  /* =========================================
     LOAD CITIES AND MUNICIPALITIES
  ========================================= */

  async function loadCities(version) {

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

    if (!regionCode || !provinceCode) {
      return false;
    }

    let cities = [];

    // INDEPENDENT CITY SUPPORT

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

    if (version !== requestVersion) return false;

    if (!cities.length) {
      throw new Error(
        "No cities found for this area."
      );
    }

    populate(
      city,
      cities,
      "Select city or municipality"
    );

    return true;
  }


  /* =========================================
     LOAD BARANGAYS
  ========================================= */

  async function loadBarangays(version) {

    const cityCode = city.value;

    resetSelect(
      barangay,
      "Loading barangays..."
    );

    if (!cityCode) return false;

    const barangays = await getLocations(
      `cities-municipalities/${cityCode}/barangays`
    );

    if (version !== requestVersion) return false;

    populate(
      barangay,
      barangays,
      "Select barangay"
    );

    return true;
  }


  /* =========================================
     AUTOMATIC REGION DETECTION FOR OLD ACCOUNTS
  ========================================= */

  async function findSavedRegion(user, version) {

    // CHECK THE EXISTING SAVED REGION FIRST

    if (
      selectSavedOption(region, user.region)
    ) {
      return true;
    }

    // NCR ACCOUNTS MAY STORE METRO MANILA
    // AS THEIR PROVINCE.

    const savedProvince = normalize(user.province);

    if (
      [
        "metro manila",
        "ncr",
        "national capital region"
      ].includes(savedProvince)
    ) {

      const ncrOption = [...region.options].find(option =>
        option.value &&
        (
          normalize(option.textContent).includes(
            "national capital region"
          ) ||
          normalize(option.textContent) === "ncr"
        )
      );

      if (ncrOption) {
        region.value = ncrOption.value;
        return true;
      }

    }

    // LOOK UP THE REGION USING THE SAVED PROVINCE

    const regionOptions = [...region.options]
      .filter(option => option.value);

    if (!savedProvince) return false;

    const allProvinces = await getLocations(
      "provinces"
    );

    if (version !== requestVersion) return false;

    const matchedProvince = allProvinces.find(item =>
      normalize(item.name) === savedProvince
    );

    if (matchedProvince) {

      const matchedRegion = regionOptions.find(
        option =>
          option.value === String(
            matchedProvince.regionCode || ""
          )
      );

      if (matchedRegion) {
        region.value = matchedRegion.value;
        return true;
      }

    }

    return false;
  }


  /* =========================================
     RESTORE CURRENT SAVED ADDRESS
  ========================================= */

  async function restoreAddress(user = {}) {

    houseStreet.value =
      user.house_street || "";

    return loadAddress(async version => {

      // 01. LOAD PHILIPPINE REGIONS

      if (!await loadRegions(version)) return;

      // 02. SELECT SAVED REGION

      const regionFound =
        await findSavedRegion(user, version);

      if (
        version !== requestVersion ||
        !regionFound
      ) {
        return;
      }

      // 03. LOAD SAVED PROVINCES

      if (!await loadProvinces(version)) return;

      if (!province.value) {

        const provinceFound =
          selectSavedOption(
            province,
            user.province
          );

        if (!provinceFound) {
          return;
        }

      }

      // 04. LOAD SAVED CITY

      if (!await loadCities(version)) return;

      let cityFound = selectSavedOption(
        city,
        user.city,
        normalizeCity
      );

      // SOME HIGHLY URBANIZED CITIES ARE
      // INDEPENDENT OF THEIR GEOGRAPHIC PROVINCE.

      if (
        !cityFound &&
        user.city &&
        province.value !== "independent"
      ) {

        const originalProvince = province.value;

        province.value = "independent";

        if (!await loadCities(version)) return;

        cityFound = selectSavedOption(
          city,
          user.city,
          normalizeCity
        );

        if (!cityFound) {

          province.value = originalProvince;

          await loadCities(version);

          return;

        }

      }

      if (!cityFound) return;

      // 05. LOAD SAVED BARANGAY

      if (!await loadBarangays(version)) return;

      selectSavedOption(
        barangay,
        user.barangay
      );

    }, "Loading your saved delivery address...");

  }


  /* =========================================
     GET ADDRESS VALUES FOR DATABASE SAVING
  ========================================= */

  function getAddressDetails() {

    const details = {

      region: selectedName(region),

      province: selectedName(province),

      city: selectedName(city),

      barangay: selectedName(barangay),

      house_street: houseStreet.value.trim()

    };

    const parts = [

      details.house_street,

      details.barangay,

      details.city,

      province.value === "independent"
        ? ""
        : details.province,

      details.region,

      "Philippines"

    ].filter(Boolean);

    return {

      ...details,

      address: parts.join(", ")

    };

  }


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

    if (preview) {

      preview.textContent = parts.length

        ? [...parts, "Philippines"].join(", ")

        : "Your complete delivery address will appear here.";

    }

    updateSubmit();
  }


  /* =========================================
     REGION CHANGE
  ========================================= */

  region.addEventListener("change", () => {

    loadAddress(async version => {

      if (!await loadProvinces(version)) return;

      if (province.value === "independent") {

        await loadCities(version);

      }

    }, "Loading provinces...");

  });


  /* =========================================
     PROVINCE CHANGE
  ========================================= */

  province.addEventListener("change", () => {

    loadAddress(
      loadCities,
      "Loading cities and municipalities..."
    );

  });


  /* =========================================
     CITY CHANGE
  ========================================= */

  city.addEventListener("change", () => {

    loadAddress(
      loadBarangays,
      "Loading barangays..."
    );

  });


  /* =========================================
     BARANGAY AND STREET EVENTS
  ========================================= */

  barangay.addEventListener(
    "change",
    updateAddressPreview
  );

  houseStreet.addEventListener(
    "input",
    updateAddressPreview
  );

  retryButton?.addEventListener("click", () => {

    if (retryAction) {
      retryAction();
    }

  });


  /* =========================================
     PUBLIC PROFILE ADDRESS FUNCTIONS
  ========================================= */

  window.JCNProfileAddress = {

    restore: restoreAddress,

    getValues: getAddressDetails,

    isComplete,

    isLoading: () => addressLoading,

    updateSubmit

  };

  updateSubmit();

})();