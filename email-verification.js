
(() => {

  /* =====================================================
     JCN EMAIL VERIFICATION
     CUSTOMER REGISTRATION
  ===================================================== */


  /* =====================================================
     API CONFIGURATION
     LOCAL TESTING AND LIVE DOMAIN
  ===================================================== */

  const isLocal = ["localhost", "127.0.0.1"]
    .includes(window.location.hostname);

  const API_URL =
    isLocal && window.location.port === "5500"
      ? "http://localhost:5000/api/auth"
      : "/api/auth";


  /* =====================================================
     STORAGE KEYS
  ===================================================== */

  const PENDING_KEY = "pendingRegistration";
  const EMAIL_KEY = "verifyEmail";

  const LOGIN_PAGE = "./customer/html/user-login.html";


  /* =====================================================
     HTML ELEMENTS
  ===================================================== */

  const emailText = document.getElementById("emailText");

  const otpForm = document.getElementById("otpForm");

  const otpInputs = Array.from(
    document.querySelectorAll(".otp-box")
  );

  const otpMessage = document.getElementById("otpMessage");

  const otpTimer = document.getElementById("otpTimer");

  const verifyOtpBtn = document.getElementById("verifyOtpBtn");

  const resendOtpBtn = document.getElementById("resendOtpBtn");


  if (
    !otpForm ||
    otpInputs.length !== 6 ||
    !verifyOtpBtn ||
    !resendOtpBtn
  ) {

    console.error("Email verification elements not found.");

    return;

  }


  /* =====================================================
     STATE
  ===================================================== */

  let pendingRegistration = null;

  let busy = false;

  let completed = false;

  let timerInterval = null;

  let resendAvailableAt = 0;


  /* =====================================================
     MESSAGE HELPER
  ===================================================== */

  function showMessage(message, type = "info") {

    if (!otpMessage) return;

    otpMessage.textContent = message;

    const colors = {

      success: "#9cffb0",
      error: "#ff8b8b",
      info: "#ffcc36"

    };

    otpMessage.style.color =
      colors[type] || colors.info;

  }


  /* =====================================================
     READ PENDING REGISTRATION
  ===================================================== */

  try {

    const pendingRaw =
      sessionStorage.getItem(PENDING_KEY);

    if (pendingRaw) {

      pendingRegistration = JSON.parse(pendingRaw);

    }

  } catch {

    pendingRegistration = null;

  }


  /* =====================================================
     CLEAR REGISTRATION DATA
  ===================================================== */

  function clearRegistrationData() {

    const keys = [

      PENDING_KEY,
      EMAIL_KEY,
      "pendingEmail",
      "pendingFirstName",
      "pendingMiddleName",
      "pendingLastName",
      "pendingPhone",
      "pendingUsername",
      "pendingPassword"

    ];

    keys.forEach(key => {

      sessionStorage.removeItem(key);

      localStorage.removeItem(key);

    });

  }


  /* =====================================================
     CHECK REGISTRATION SESSION
  ===================================================== */

  if (
    !pendingRegistration ||
    !pendingRegistration.email ||
    !pendingRegistration.username ||
    !pendingRegistration.password
  ) {

    clearRegistrationData();

    emailText.textContent = "Registration session not found.";

    showMessage(
      "Please return to registration and complete your details.",
      "error"
    );

    verifyOtpBtn.disabled = true;

    resendOtpBtn.disabled = true;

    return;

  }


  /* =====================================================
     CHECK COMPLETE REGISTRATION DATA
  ===================================================== */

  const requiredFields = [

    "firstName",
    "lastName",
    "phone",
    "email",
    "username",
    "password",
    "region",
    "province",
    "city",
    "barangay",
    "house_street"

  ];

  const incompleteRegistration = requiredFields.some(
    field => !String(
      pendingRegistration[field] || ""
    ).trim()
  );

  if (
    incompleteRegistration ||
    pendingRegistration.acceptTerms !== true ||
    pendingRegistration.acceptPrivacy !== true
  ) {

    showMessage(
      "Registration details are incomplete. Please register again.",
      "error"
    );

    verifyOtpBtn.disabled = true;

    resendOtpBtn.disabled = true;

    return;

  }


  /* =====================================================
     DISPLAY REGISTERED EMAIL
  ===================================================== */

  const verificationEmail =
    pendingRegistration.email.trim().toLowerCase();

  emailText.textContent = verificationEmail;


  /* =====================================================
     OTP EXPIRATION
  ===================================================== */

  let expiresAt =
    Number(pendingRegistration.expiresAt) || 0;


  /* =====================================================
     BUTTON STATE
  ===================================================== */

  function updateButtons() {

    const expired = Date.now() >= expiresAt;

    const cooldown =
      Math.max(
        0,
        Math.ceil(
          (resendAvailableAt - Date.now()) / 1000
        )
      );

    verifyOtpBtn.disabled =
      busy || completed || expired;

    resendOtpBtn.disabled =
      busy || completed || cooldown > 0;

    if (!busy && !completed) {

      verifyOtpBtn.textContent = "Verify Code";

      resendOtpBtn.textContent =
        cooldown > 0
          ? `Resend Code (${cooldown}s)`
          : "Resend Code";

    }

  }


  /* =====================================================
     OTP COUNTDOWN
  ===================================================== */

  function updateTimer() {

    if (completed) return;

    const remaining = Math.max(
      0,
      Math.ceil(
        (expiresAt - Date.now()) / 1000
      )
    );

    const minutes = Math.floor(remaining / 60);

    const seconds = remaining % 60;

    if (otpTimer) {

      if (remaining === 0) {

        otpTimer.textContent =
          "Verification code expired. Request a new code.";

        otpTimer.style.color = "#ff8b8b";

      } else {

        otpTimer.textContent =
          `Code expires in ${minutes}:` +
          String(seconds).padStart(2, "0");

        otpTimer.style.color = "#aaaaaa";

      }

    }

    updateButtons();

  }

  function startTimer() {

    clearInterval(timerInterval);

    updateTimer();

    timerInterval = setInterval(
      updateTimer,
      1000
    );

  }


  /* =====================================================
     OTP INPUT HANDLING
  ===================================================== */

  otpInputs.forEach((input, index) => {

    input.addEventListener("input", () => {

      input.value = input.value
        .replace(/\D/g, "")
        .slice(0, 1);

      if (
        input.value &&
        index < otpInputs.length - 1
      ) {

        otpInputs[index + 1].focus();

      }

    });


    /* BACKSPACE AND ARROW KEYS */

    input.addEventListener("keydown", event => {

      if (
        event.key === "Backspace" &&
        !input.value &&
        index > 0
      ) {

        otpInputs[index - 1].focus();

      }

      if (
        event.key === "ArrowLeft" &&
        index > 0
      ) {

        otpInputs[index - 1].focus();

      }

      if (
        event.key === "ArrowRight" &&
        index < otpInputs.length - 1
      ) {

        otpInputs[index + 1].focus();

      }

    });


    /* PASTE COMPLETE OTP */

    input.addEventListener("paste", event => {

      event.preventDefault();

      const pasted = event.clipboardData
        .getData("text")
        .replace(/\D/g, "")
        .slice(0, 6);

      otpInputs.forEach((field, position) => {

        field.value = pasted[position] || "";

      });

      otpInputs[
        Math.min(
          pasted.length,
          otpInputs.length - 1
        )
      ].focus();

    });

  });


  /* =====================================================
     GET AND CLEAR OTP
  ===================================================== */

  function getOtp() {

    return otpInputs
      .map(input => input.value.trim())
      .join("");

  }

  function clearOtp() {

    otpInputs.forEach(input => {

      input.value = "";

    });

    otpInputs[0].focus();

  }


  /* =====================================================
     API REQUEST HELPER
  ===================================================== */

  async function apiRequest(endpoint, payload) {

    const controller = new AbortController();

    const timeout = setTimeout(() => {

      controller.abort();

    }, 30000);

    try {

      const response = await fetch(

        `${API_URL}/${endpoint}`,

        {

          method: "POST",

          headers: {

            "Content-Type": "application/json",

            "Accept": "application/json"

          },

          cache: "no-store",

          signal: controller.signal,

          body: JSON.stringify(payload)

        }

      );


      /* SAFE JSON HANDLING */

      const data = await response.json()
        .catch(() => null);


      if (!data) {

        throw new Error(

          `Server returned an invalid response ` +
          `(HTTP ${response.status}). ` +
          `Please check the API configuration.`

        );

      }


      if (
        !response.ok ||
        data.success !== true
      ) {

        throw new Error(

          data.message ||
          `Request failed (${response.status}).`

        );

      }

      return data;

    } catch (error) {

      if (error.name === "AbortError") {

        throw new Error(

          "Request timed out. Please try again."

        );

      }

      if (error instanceof TypeError) {

        throw new Error(

          "Cannot connect to the backend server. " +
          "Please check your connection."

        );

      }

      throw error;

    } finally {

      clearTimeout(timeout);

    }

  }


  /* =====================================================
     VERIFY OTP AND CREATE CUSTOMER ACCOUNT
  ===================================================== */

  otpForm.addEventListener("submit", async event => {

    event.preventDefault();

    if (busy || completed) return;

    const otp = getOtp();


    /* VALIDATE OTP */

    if (!/^\d{6}$/.test(otp)) {

      showMessage(

        "Please enter the complete 6-digit verification code.",

        "error"

      );

      return;

    }


    /* CHECK EXPIRATION */

    if (Date.now() >= expiresAt) {

      showMessage(

        "Verification code expired. Please resend the code.",

        "error"

      );

      return;

    }


    busy = true;

    updateButtons();

    verifyOtpBtn.textContent = "Verifying...";

    showMessage(

      "Verifying your email and creating your account...",

      "info"

    );


    try {

      /* COMPLETE REGISTRATION PAYLOAD */

      const registrationData = {

        // PERSONAL INFORMATION

        firstName:
          pendingRegistration.firstName,

        middleName:
          pendingRegistration.middleName || "",

        lastName:
          pendingRegistration.lastName,

        phone:
          pendingRegistration.phone,

        email:
          verificationEmail,

        username:
          pendingRegistration.username,

        password:
          pendingRegistration.password,


        // DELIVERY ADDRESS

        region:
          pendingRegistration.region,

        province:
          pendingRegistration.province,

        city:
          pendingRegistration.city,

        barangay:
          pendingRegistration.barangay,

        house_street:
          pendingRegistration.house_street,

        address:
          pendingRegistration.address,


        // POLICY ACCEPTANCE

        acceptTerms:
          pendingRegistration.acceptTerms,

        acceptPrivacy:
          pendingRegistration.acceptPrivacy,


        // EMAIL VERIFICATION

        otp_method: "email",

        otp

      };


      /* ===============================================
         DIRECT REGISTRATION REQUEST

         THE BACKEND VERIFIES THE OTP BEFORE
         SAVING THE CUSTOMER ACCOUNT.
      =============================================== */

      await apiRequest(

        "register",

        registrationData

      );


      /* SUCCESS */

      completed = true;

      clearInterval(timerInterval);

      clearRegistrationData();

      pendingRegistration = null;

      otpInputs.forEach(input => {

        input.disabled = true;

        input.value = "";

      });

      verifyOtpBtn.disabled = true;

      resendOtpBtn.disabled = true;

      verifyOtpBtn.textContent = "Verified Successfully";

      if (otpTimer) {

        otpTimer.textContent = "";

      }

      showMessage(

        "Registration successful! Redirecting to login...",

        "success"

      );


      /* REDIRECT TO CUSTOMER LOGIN */

      setTimeout(() => {

        window.location.replace(LOGIN_PAGE);

      }, 1000);


    } catch (error) {

      console.error(

        "VERIFY / REGISTER ERROR:",

        error.message

      );

      showMessage(

        error.message ||
        "Unable to complete registration.",

        "error"

      );

    } finally {

      busy = false;

      updateButtons();

    }

  });


  /* =====================================================
     RESEND EMAIL OTP
  ===================================================== */

  resendOtpBtn.addEventListener("click", async () => {

    if (
      busy ||
      completed ||
      Date.now() < resendAvailableAt
    ) return;


    busy = true;

    updateButtons();

    resendOtpBtn.textContent = "Sending...";

    showMessage(

      "Sending a new verification code...",

      "info"

    );


    try {

      const data = await apiRequest(

        "send-otp",

        {

          email: verificationEmail,

          username: pendingRegistration.username,

          phone: pendingRegistration.phone,

          otp_method: "email"

        }

      );


      /* RESET OTP EXPIRATION */

      expiresAt =
        Date.now() + 5 * 60 * 1000;

      pendingRegistration.expiresAt =
        expiresAt;


      /* SAVE UPDATED REGISTRATION SESSION */

      sessionStorage.setItem(

        PENDING_KEY,

        JSON.stringify(pendingRegistration)

      );


      /* RESEND COOLDOWN */

      resendAvailableAt =
        Date.now() + 60 * 1000;


      clearOtp();

      startTimer();


      showMessage(

        data.message ||
        "A new verification code has been sent.",

        "success"

      );


    } catch (error) {

      console.error(

        "RESEND OTP ERROR:",

        error.message

      );

      showMessage(

        error.message ||
        "Unable to resend verification code.",

        "error"

      );

    } finally {

      busy = false;

      updateButtons();

    }

  });


  /* =====================================================
     INITIALIZATION
  ===================================================== */

  startTimer();

  otpInputs[0].focus();

})();
