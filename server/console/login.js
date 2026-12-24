const form = document.querySelector('form')
const password = document.querySelector('input')
const message = document.querySelector('[role=alert]')
form.onsubmit = async event => {
  event.preventDefault()
  form.querySelector('button').disabled = true
  message.textContent = ''
  try {
    const res = await fetch('/console/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: password.value }) })
    if (res.ok) return location.reload()
    message.textContent = res.status === 401 ? 'Incorrect password.' : res.status === 429
      ? 'Too many attempts. Try again in a few minutes.' : 'The console is unavailable.'
    password.select()
  } catch {
    message.textContent = 'Could not connect. Try again.'
  } finally {
    form.querySelector('button').disabled = false
  }
}
