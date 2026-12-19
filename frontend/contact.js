const form = document.querySelector("#project-form")

if (form instanceof HTMLFormElement) {
  const status = form.querySelector("#project-form-status")
  const submitButton = form.querySelector('button[type="submit"]')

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
      if (status) status.textContent = result?.message || "Thanks — your project details have been sent."
    } catch (error) {
      if (status) {
        status.textContent = error instanceof Error
          ? error.message
          : "We couldn't send your message. Please try again."
      }
    } finally {
      if (submitButton instanceof HTMLButtonElement) {
        submitButton.disabled = false
        submitButton.textContent = "Send message"
      }
    }
  })
}
