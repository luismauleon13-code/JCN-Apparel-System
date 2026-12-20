/* =========================================================
   JCN PERMANENT CUSTOMER PROFILE PICTURE
========================================================= */

(() => {

  const API_URL =
    ["localhost", "127.0.0.1"].includes(location.hostname) &&
    location.port === "5500"
      ? (window.location.origin + "")
      : "";

  const ENDPOINT =
    `${API_URL}/api/customer/profile-picture`;

  const MAX_FILE_SIZE = 2 * 1024 * 1024;

  const ALLOWED_TYPES = [
    "image/jpeg",
    "image/png",
    "image/webp"
  ];

  const IMAGE_SIZE = 400;

  let photoBusy = false;
  let refreshTimer = null;


  // =====================================================
  // CUSTOMER SESSION
  // =====================================================

  function getCustomer() {
    try {
      return JSON.parse(
        localStorage.getItem("customerUser") || "{}"
      );
    } catch {
      return {};
    }
  }

  function getToken() {
    return localStorage.getItem("customerToken") || "";
  }

  function getLegacyKey() {
    const user = getCustomer();

    return user.id
      ? `jcnProfilePicture_${user.id}`
      : null;
  }


  // =====================================================
  // ALERT
  // =====================================================

  function photoAlert(icon, title, text) {

    return Swal.fire({
      icon,
      title,
      text,
      confirmButtonText: "OK",
      background: "#191a1e",
      color: "#ffffff",
      confirmButtonColor: "#d4af37"
    });

  }


  // =====================================================
  // SECURE API REQUEST
  // =====================================================

  async function requestPhoto(method = "GET", body = null) {

    const token = getToken();
    const customerId = getCustomer().id;

    if (!token || !customerId) {
      throw new Error("Please login again.");
    }

    const options = {
      method,
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${token}`
      }
    };

    if (body) {
      options.body = body;
    }

    const response = await fetch(
      ENDPOINT,
      options
    );

    const data = await response.json().catch(() => null);

    if (
      getToken() !== token ||
      String(getCustomer().id) !== String(customerId)
    ) {
      throw new Error("Customer session has changed.");
    }

    if (!response.ok || !data?.success) {
      throw new Error(
        data?.message ||
        `Request failed (${response.status})`
      );
    }

    return data;

  }


  // =====================================================
  // DISPLAY PROFILE PICTURE
  // =====================================================

  function displayProfilePicture(source) {

    const image =
      document.getElementById("profilePicture");

    const icon =
      document.getElementById("defaultProfileIcon");

    const uploadButton =
      document.getElementById("uploadProfilePictureBtn");

    const removeButton =
      document.getElementById("removeProfilePictureBtn");

    if (!image || !icon) return;

    let validSource = false;

    if (typeof source === "string" && source) {

      try {
        const url = new URL(source);

        validSource = url.protocol === "https:";
      } catch {
        validSource = false;
      }

    }

    if (validSource) {

      image.referrerPolicy = "no-referrer";

      image.src = source;
      image.hidden = false;

      icon.hidden = true;

      if (uploadButton) {
        uploadButton.innerHTML = `
          <i class="fa-solid fa-image"></i>
          Change Photo
        `;
      }

      if (removeButton) {
        removeButton.hidden = false;
      }

    } else {

      image.removeAttribute("src");

      image.hidden = true;
      icon.hidden = false;

      if (uploadButton) {
        uploadButton.innerHTML = `
          <i class="fa-solid fa-image"></i>
          Upload Photo
        `;
      }

      if (removeButton) {
        removeButton.hidden = true;
      }

    }

  }


  // =====================================================
  // BUTTON LOADING STATES
  // =====================================================

  function setPhotoLoading(loading) {

    photoBusy = loading;

    [
      "profileCameraBtn",
      "uploadProfilePictureBtn",
      "removeProfilePictureBtn",
      "profilePictureInput"
    ].forEach(id => {

      const element =
        document.getElementById(id);

      if (element) {
        element.disabled = loading;
      }

    });

  }


  // =====================================================
  // REFRESH PRIVATE IMAGE URL
  // =====================================================

  function schedulePhotoRefresh() {

    clearTimeout(refreshTimer);

    // Refresh before the 15-minute URL expiration.

    refreshTimer = setTimeout(() => {

      if (photoBusy) {
        schedulePhotoRefresh();
        return;
      }

      loadProfilePicture(false);

    }, 12 * 60 * 1000);

  }


  // =====================================================
  // LOAD SAVED PROFILE PICTURE
  // =====================================================

  async function loadProfilePicture(
    allowMigration = true
  ) {

    if (photoBusy || !getToken()) return;

    setPhotoLoading(true);

    try {

      const data = await requestPhoto("GET");

      displayProfilePicture(
        data.profile_picture_url
      );

      if (data.profile_picture_url) {

        schedulePhotoRefresh();

      } else {

        clearTimeout(refreshTimer);

        // Only offer migration when no cloud picture
        // exists and the profile has not been removed.

        if (
          allowMigration &&
          !data.profile_picture_updated_at
        ) {
          await migrateLegacyPhoto();
        }

      }

    } catch (error) {

      console.error(
        "PROFILE PICTURE LOAD ERROR:",
        error.message
      );

      // Retry later without deleting the saved picture.

      schedulePhotoRefresh();

      if (allowMigration) {

        await photoAlert(
          "warning",
          "Profile Photo Unavailable",
          error.message
        );

      }

    } finally {

      setPhotoLoading(false);

    }

  }


  // =====================================================
  // COMPRESS AND CROP IMAGE TO 400 x 400
  // =====================================================

  function prepareProfileImage(file) {

    return new Promise((resolve, reject) => {

      const image = new Image();

      const objectURL =
        URL.createObjectURL(file);

      image.onload = () => {

        try {

          if (
            !image.naturalWidth ||
            !image.naturalHeight
          ) {
            throw new Error(
              "Invalid image dimensions."
            );
          }

          const canvas =
            document.createElement("canvas");

          canvas.width = IMAGE_SIZE;
          canvas.height = IMAGE_SIZE;

          const context =
            canvas.getContext("2d");

          if (!context) {
            throw new Error(
              "Image processing unavailable."
            );
          }

          const cropSize = Math.min(
            image.naturalWidth,
            image.naturalHeight
          );

          const startX =
            (image.naturalWidth - cropSize) / 2;

          const startY =
            (image.naturalHeight - cropSize) / 2;

          context.fillStyle = "#ffffff";

          context.fillRect(
            0,
            0,
            IMAGE_SIZE,
            IMAGE_SIZE
          );

          context.drawImage(
            image,
            startX,
            startY,
            cropSize,
            cropSize,
            0,
            0,
            IMAGE_SIZE,
            IMAGE_SIZE
          );

          canvas.toBlob(blob => {

            if (!blob) {

              reject(
                new Error(
                  "Unable to compress image."
                )
              );

              return;

            }

            resolve(blob);

          }, "image/jpeg", 0.85);

        } catch (error) {

          reject(error);

        } finally {

          URL.revokeObjectURL(objectURL);

        }

      };

      image.onerror = () => {

        URL.revokeObjectURL(objectURL);

        reject(
          new Error("Invalid or damaged image.")
        );

      };

      image.src = objectURL;

    });

  }


  // =====================================================
  // SAVE PHOTO TO SUPABASE THROUGH BACKEND
  // =====================================================

  async function savePhoto(blob) {

    if (
      !blob ||
      blob.size > MAX_FILE_SIZE
    ) {
      throw new Error(
        "Invalid image or file exceeds 2 MB."
      );
    }

    const formData = new FormData();

    formData.append(
      "profile_picture",
      blob,
      "profile.jpg"
    );

    const data = await requestPhoto(
      "POST",
      formData
    );

    displayProfilePicture(
      data.profile_picture_url
    );

    schedulePhotoRefresh();

    return data;

  }


  // =====================================================
  // OPTIONAL MIGRATION OF OLD BROWSER PHOTO
  // =====================================================

  async function migrateLegacyPhoto() {

    const key = getLegacyKey();

    if (!key) return;

    const oldPicture =
      localStorage.getItem(key);

    if (
      !oldPicture ||
      !oldPicture.startsWith(
        "data:image/jpeg;base64,"
      )
    ) {
      return;
    }

    const token = getToken();

    const result = await Swal.fire({

      icon: "question",

      title: "Save Your Existing Profile Photo?",

      text:
        "Your previous photo is saved only on this browser. " +
        "Would you like to save it to your account " +
        "so it appears on all your devices?",

      showCancelButton: true,

      confirmButtonText: "Save to Account",

      cancelButtonText: "Not Now",

      background: "#191a1e",

      color: "#ffffff",

      confirmButtonColor: "#d4af37"

    });

    if (
      !result.isConfirmed ||
      getLegacyKey() !== key ||
      getToken() !== token
    ) {
      return;
    }

    try {

      // Recheck before migrating to avoid replacing
      // a picture already saved from another device.

      const currentPhoto =
        await requestPhoto("GET");

      if (
        currentPhoto.profile_picture_url ||
        currentPhoto.profile_picture_updated_at
      ) {

        displayProfilePicture(
          currentPhoto.profile_picture_url
        );

        if (currentPhoto.profile_picture_url) {
          schedulePhotoRefresh();
        }

        return;

      }

      const response = await fetch(oldPicture);

      const blob = await response.blob();

      if (
        getLegacyKey() !== key ||
        getToken() !== token
      ) {
        return;
      }

      await savePhoto(blob);

      // Remove the old copy only after successful upload.

      localStorage.removeItem(key);

      await photoAlert(
        "success",
        "Profile Photo Saved",
        "Your photo is now saved to your account."
      );

    } catch (error) {

      console.error(
        "PHOTO MIGRATION ERROR:",
        error.message
      );

      await photoAlert(
        "error",
        "Unable to Save Photo",
        error.message
      );

    }

  }


  // =====================================================
  // UPLOAD OR CHANGE PROFILE PICTURE
  // =====================================================

  async function uploadProfilePicture(event) {

    const input = event.target;

    const file = input.files?.[0];

    if (!file || photoBusy) return;

    const customerId = getCustomer().id;

    const token = getToken();

    try {

      if (!customerId || !token) {

        throw new Error(
          "Please login again."
        );

      }

      if (!ALLOWED_TYPES.includes(file.type)) {

        throw new Error(
          "Please select a JPG, PNG or WEBP image."
        );

      }

      if (file.size > MAX_FILE_SIZE) {

        throw new Error(
          "Image must not exceed 2 MB."
        );

      }

      setPhotoLoading(true);

      const blob =
        await prepareProfileImage(file);

      if (
        String(getCustomer().id) !== String(customerId) ||
        getToken() !== token
      ) {

        throw new Error(
          "Customer session changed."
        );

      }

      await savePhoto(blob);

      const legacyKey = getLegacyKey();

      if (legacyKey) {
        localStorage.removeItem(legacyKey);
      }

      await photoAlert(

        "success",

        "Profile Photo Updated",

        "Your profile picture has been saved. " +
        "It will appear whenever you sign in " +
        "on your other devices."

      );

    } catch (error) {

      console.error(
        "UPLOAD PROFILE PHOTO ERROR:",
        error.message
      );

      await photoAlert(
        "error",
        "Upload Failed",
        error.message
      );

    } finally {

      input.value = "";

      setPhotoLoading(false);

    }

  }


  // =====================================================
  // REMOVE PROFILE PICTURE
  // =====================================================

  async function removeProfilePicture() {

    if (photoBusy || !getToken()) return;

    const customerId = getCustomer().id;
    const token = getToken();

    setPhotoLoading(true);

    try {

      const result = await Swal.fire({

        icon: "warning",

        title: "Remove Profile Photo?",

        text:
          "Your profile picture will be removed " +
          "from your account on all devices.",

        showCancelButton: true,

        confirmButtonText: "Remove Photo",

        cancelButtonText: "Cancel",

        background: "#191a1e",

        color: "#ffffff",

        confirmButtonColor: "#dc2626",

        cancelButtonColor: "#555555"

      });

      if (!result.isConfirmed) return;

      if (
        String(getCustomer().id) !== String(customerId) ||
        getToken() !== token
      ) {
        throw new Error(
          "Customer session changed."
        );
      }

      await requestPhoto("DELETE");

      clearTimeout(refreshTimer);

      const legacyKey = getLegacyKey();

      if (legacyKey) {
        localStorage.removeItem(legacyKey);
      }

      displayProfilePicture(null);

      await photoAlert(
        "success",
        "Photo Removed",
        "Your profile photo has been removed."
      );

    } catch (error) {

      await photoAlert(
        "error",
        "Remove Failed",
        error.message
      );

    } finally {

      setPhotoLoading(false);

    }

  }


  // =====================================================
  // INITIALIZATION
  // =====================================================

  function initializeCamera(button) {
    const dialog = document.getElementById("profileCameraDialog");
    if (!button || !dialog) return;

    const video = document.getElementById("profileLive");
    const still = document.getElementById("profileStill");
    const capture = document.getElementById("cameraCapture");
    const retake = document.getElementById("cameraRetake");
    const use = document.getElementById("cameraUse");
    const status = document.getElementById("cameraStatus");
    let session;

    function stop(stream) {
      stream?.getTracks().forEach(track => track.stop());
    }

    function release() {
      stop(video.srcObject);
      video.srcObject = null;
    }

    function close() {
      if (!session) return;
      session = null;
      release();
      still.width = 0;
      dialog.close();
      setPhotoLoading(false);
    }

    function current(attempt) {
      return session === attempt && dialog.open &&
        attempt.token === getToken() && attempt.customer === getCustomer().id;
    }

    function unavailable(message) {
      close();
      photoAlert("warning", "Camera unavailable", message + " You can also choose a photo from your device.");
    }

    async function preview() {
      const attempt = { token: getToken(), customer: getCustomer().id };
      if (!attempt.token || !attempt.customer) return close();
      session = attempt;
      setPhotoLoading(true);
      if (!dialog.open) dialog.showModal();
      still.width = 0;
      still.hidden = retake.hidden = use.hidden = true;
      capture.hidden = video.hidden = false;
      capture.disabled = true;
      status.textContent = "Waiting for camera access…";
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "user" } }, audio: false
        });
        // The permission prompt can outlive a cancelled or replaced dialog.
        if (!current(attempt)) {
          stop(stream);
          if (session === attempt) close();
          return;
        }
        video.srcObject = stream;
        const track = stream.getVideoTracks()[0];
        track.addEventListener("ended", () => {
          if (current(attempt) && video.srcObject === stream) unavailable("Camera access ended.");
        }, { once: true });
        await video.play();
        if (!current(attempt)) return;
        if (!video.videoWidth || !video.videoHeight || track.readyState === "ended") throw Error();
        status.textContent = "Center your face in the frame.";
        capture.disabled = false;
      } catch (error) {
        if (session !== attempt) return;
        const messages = {
          NotAllowedError: "Allow camera access in your browser settings, then try again.",
          NotFoundError: "No camera was found on this device.",
          NotReadableError: "Close other apps using the camera and try again."
        };
        unavailable(messages[error.name] || "The camera could not start. Please try again.");
      }
    }

    button.addEventListener("click", () => {
      if (photoBusy || session) return;
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !dialog.showModal) {
        return unavailable("Use a supported browser on a secure connection.");
      }
      preview();
    });
    capture.addEventListener("click", () => {
      if (!session || capture.disabled || !video.srcObject) return;
      if (!current(session)) return close();
      try {
        const w = video.videoWidth, h = video.videoHeight;
        const side = Math.min(w, h);
        if (!side) throw Error();
        still.width = still.height = IMAGE_SIZE;
        still.getContext("2d").drawImage(video, (w - side) / 2, (h - side) / 2,
          side, side, 0, 0, IMAGE_SIZE, IMAGE_SIZE);
        release();
        video.hidden = capture.hidden = true;
        still.hidden = retake.hidden = use.hidden = false;
        status.textContent = "Review your photo before saving.";
        use.focus();
      } catch {
        unavailable("We couldn’t capture a frame. Please try again.");
      }
    });
    retake.addEventListener("click", () => {
      if (!session || !current(session)) return close();
      preview();
    });
    use.addEventListener("click", () => {
      const attempt = session;
      if (!attempt || !current(attempt) || still.hidden || use.disabled) return;
      use.disabled = true;
      still.toBlob(async blob => {
        use.disabled = false;
        if (session !== attempt) return;
        if (!current(attempt)) return close();
        close();
        setPhotoLoading(true);
        try {
          await savePhoto(blob);
          if (attempt.token === getToken()) localStorage.removeItem(getLegacyKey());
          await photoAlert("success", "Profile Photo Updated", "Your profile photo has been saved.");
        } catch (error) {
          await photoAlert("error", "Unable to Save Photo", error.message);
        } finally {
          setPhotoLoading(false);
        }
      }, "image/jpeg", 0.85);
    });
    document.getElementById("cameraCancel").addEventListener("click", close);
    dialog.addEventListener("cancel", close);
    dialog.addEventListener("close", () => { if (!dialog.open) close(); });
    window.addEventListener("pagehide", close);
    document.addEventListener("visibilitychange", () => { if (document.hidden) close(); });
    window.addEventListener("storage", event => {
      if (!event.key || event.key === "customerUser" || event.key === "customerToken") close();
    });
  }

  function initializeProfilePicture() {

    if (!getCustomer().id || !getToken()) {
      return;
    }

    const input =
      document.getElementById("profilePictureInput");

    const cameraButton =
      document.getElementById("profileCameraBtn");

    const uploadButton =
      document.getElementById("uploadProfilePictureBtn");

    const removeButton =
      document.getElementById("removeProfilePictureBtn");

    if (!input) return;

    if (input.dataset.photoInitialized === "true") {
      return;
    }

    input.dataset.photoInitialized = "true";

    initializeCamera(cameraButton);

    uploadButton?.addEventListener(
      "click",
      () => {
        if (!photoBusy) input.click();
      }
    );

    input.addEventListener(
      "change",
      uploadProfilePicture
    );

    removeButton?.addEventListener(
      "click",
      removeProfilePicture
    );

    loadProfilePicture();


    // Reload updated photo when returning to this tab.

    document.addEventListener(
      "visibilitychange",
      () => {

        if (
          document.visibilityState === "visible" &&
          !photoBusy
        ) {
          loadProfilePicture(false);
        }

      }
    );

    window.addEventListener("pageshow", event => {

      if (event.persisted && !photoBusy) {
        loadProfilePicture(false);
      }

    });

    // Hide the previous picture if the account
    // changes in another browser tab.

    window.addEventListener("storage", event => {

      if (event.key === "customerToken") {

        clearTimeout(refreshTimer);

        displayProfilePicture(null);

        window.location.reload();

      }

    });

  }


  if (document.readyState === "loading") {

    document.addEventListener(
      "DOMContentLoaded",
      initializeProfilePicture
    );

  } else {

    initializeProfilePicture();

  }

})();