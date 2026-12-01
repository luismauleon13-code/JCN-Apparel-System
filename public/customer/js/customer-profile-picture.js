/* =========================================================
   JCN CUSTOMER PROFILE PICTURE
   Browser-local version
========================================================= */

(() => {

  const MAX_FILE_SIZE = 2 * 1024 * 1024;

  const ALLOWED_TYPES = [
    "image/jpeg",
    "image/png",
    "image/webp"
  ];

  const IMAGE_SIZE = 400;

  let photoBusy = false;


  /* =========================================
     GET CUSTOMER
  ========================================= */

  function getPhotoCustomer() {

    try {

      return JSON.parse(
        localStorage.getItem("customerUser") || "{}"
      );

    } catch {

      return {};

    }

  }


  /* =========================================
     CUSTOMER-SPECIFIC PHOTO STORAGE
  ========================================= */

  function getPhotoStorageKey() {

    const customer = getPhotoCustomer();

    return customer.id

      ? `jcnProfilePicture_${customer.id}`

      : null;

  }


  /* =========================================
     ALERT
  ========================================= */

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


  /* =========================================
     DISPLAY PROFILE PICTURE
  ========================================= */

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

    if (
      typeof source === "string" &&
      /^data:image\/jpeg;base64,/.test(source)
    ) {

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


  /* =========================================
     LOAD EXISTING PROFILE PICTURE
  ========================================= */

  function loadProfilePicture() {

    const key = getPhotoStorageKey();

    if (!key) return;

    try {

      displayProfilePicture(
        localStorage.getItem(key)
      );

    } catch (error) {

      console.error(
        "PROFILE PICTURE LOAD ERROR:",
        error
      );

      displayProfilePicture(null);

    }

  }


  /* =========================================
     IMAGE COMPRESSION AND CENTER CROP
  ========================================= */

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
              "Image processing is unavailable."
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

          // WHITE BACKGROUND FOR TRANSPARENT IMAGES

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

          const compressedImage =

            canvas.toDataURL(
              "image/jpeg",
              0.85
            );

          if (
            !compressedImage.startsWith(
              "data:image/jpeg;base64,"
            )
          ) {

            throw new Error(
              "Unable to compress the image."
            );

          }

          resolve(compressedImage);

        } catch (error) {

          reject(error);

        } finally {

          URL.revokeObjectURL(objectURL);

        }

      };

      image.onerror = () => {

        URL.revokeObjectURL(objectURL);

        reject(
          new Error("Invalid or damaged image file.")
        );

      };

      image.src = objectURL;

    });

  }


  /* =========================================
     CONTROL BUTTON STATES
  ========================================= */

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


  /* =========================================
     UPLOAD PROFILE PICTURE
  ========================================= */

  async function uploadProfilePicture(event) {

    const input = event.target;

    const file = input.files?.[0];

    if (!file || photoBusy) return;

    const key = getPhotoStorageKey();

    try {

      if (
        !key ||
        !localStorage.getItem("customerToken")
      ) {

        throw new Error(
          "Please login again."
        );

      }

      // VALIDATE IMAGE FORMAT

      if (!ALLOWED_TYPES.includes(file.type)) {

        throw new Error(
          "Please select a JPG, PNG or WEBP image."
        );

      }

      // VALIDATE IMAGE SIZE

      if (file.size > MAX_FILE_SIZE) {

        throw new Error(
          "Image must not exceed 2 MB."
        );

      }

      setPhotoLoading(true);

      // COMPRESS AND CROP IMAGE

      const image = await prepareProfileImage(
        file
      );

      // MAKE SURE THE CUSTOMER DID NOT CHANGE

      if (getPhotoStorageKey() !== key) {

        throw new Error(
          "Customer session changed. Please try again."
        );

      }

      // SAVE CUSTOMER PHOTO

      localStorage.setItem(
        key,
        image
      );

      displayProfilePicture(image);

      await photoAlert(

        "success",

        "Profile Photo Updated",

        "Your profile picture has been saved on this browser."

      );

    } catch (error) {

      console.error(
        "PROFILE PHOTO ERROR:",
        error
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


  /* =========================================
     REMOVE PROFILE PICTURE
  ========================================= */

  async function removeProfilePicture() {

    if (photoBusy) return;

    const key = getPhotoStorageKey();

    if (!key) return;

    const result = await Swal.fire({

      icon: "warning",

      title: "Remove Profile Photo?",

      text: "Your default profile icon will be restored.",

      showCancelButton: true,

      confirmButtonText: "Remove Photo",

      cancelButtonText: "Cancel",

      background: "#191a1e",

      color: "#ffffff",

      confirmButtonColor: "#dc2626",

      cancelButtonColor: "#555555"

    });

    if (
      !result.isConfirmed ||
      getPhotoStorageKey() !== key
    ) {

      return;

    }

    try {

      localStorage.removeItem(key);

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

    }

  }


  /* =========================================
     INITIALIZATION
  ========================================= */

  document.addEventListener(
    "DOMContentLoaded",
    () => {

      const customer = getPhotoCustomer();

      if (
        !customer.id ||
        !localStorage.getItem("customerToken")
      ) {

        return;

      }

      const input = document.getElementById(
        "profilePictureInput"
      );

      const cameraButton = document.getElementById(
        "profileCameraBtn"
      );

      const uploadButton = document.getElementById(
        "uploadProfilePictureBtn"
      );

      const removeButton = document.getElementById(
        "removeProfilePictureBtn"
      );

      if (!input) return;

      cameraButton?.addEventListener(
        "click",
        () => input.click()
      );

      uploadButton?.addEventListener(
        "click",
        () => input.click()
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

    }
  );

})();