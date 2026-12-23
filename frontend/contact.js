const form = document.querySelector("#project-form")

if (form instanceof HTMLFormElement) {
  const status = form.querySelector("#project-form-status")
  const submitButton = form.querySelector('button[type="submit"]')
  const toast = document.querySelector("#form-toast")
  let toastTimer

  function showToast(message, kind) {
    if (!(toast instanceof HTMLElement)) return
    window.clearTimeout(toastTimer)
    toast.textContent = message
    toast.dataset.kind = kind
    toast.hidden = false
    toastTimer = window.setTimeout(() => {
      toast.hidden = true
    }, 6000)
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault()
    if (!form.reportValidity()) return

    const backendUrl = document.querySelector('meta[name="backend-url"]')?.getAttribute("content")?.trim()
    const action = form.getAttribute("action") || "/project"
    const endpoint = backendUrl
      ? new URL(action, backendUrl)
      : new URL(action, window.location.href)
    const formData = new FormData(form)
    const payload = Object.fromEntries(formData.entries())

    if (submitButton instanceof HTMLButtonElement) {
      submitButton.disabled = true
      submitButton.textContent = "Sending…"
    }
    if (status) status.textContent = "Sending your project details…"

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
      const result = await response.json().catch(() => null)

      if (!response.ok) {
        throw new Error(result?.message || "We couldn't send your message. Please try again.")
      }

      form.reset()
      const message = result?.message || "Thanks — your project details have been sent."
      if (status) status.textContent = message
      showToast(message, "success")
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : "We couldn't send your message. Please try again."
      if (status) {
        status.textContent = message
      }
      showToast(message, "error")
    } finally {
      if (submitButton instanceof HTMLButtonElement) {
        submitButton.disabled = false
        submitButton.textContent = "Send message"
      }
    }
  })
}
