const tg = window.Telegram?.WebApp
const inTelegram = Boolean(tg?.initData)
const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname)
const $ = (id) => document.getElementById(id)

let tasks = []
let editing = null // the task open in the sheet, or null when adding
let toastTimer

// ---------- Telegram ----------

function savedTheme() {
    try {
        return localStorage.getItem("theme") === "dark" ? "dark" : "light"
    } catch {
        return "light"
    }
}

function applyTheme(theme) {
    document.documentElement.dataset.theme = theme
    $("themeLight").setAttribute("aria-pressed", theme === "light")
    $("themeDark").setAttribute("aria-pressed", theme === "dark")
    if (inTelegram && tg.isVersionAtLeast("6.1")) {
        const color = getComputedStyle(document.documentElement).getPropertyValue("--page").trim()
        tg.setHeaderColor(tg.isVersionAtLeast("6.9") ? color : "bg_color")
        tg.setBackgroundColor(color)
    }
}

function chooseTheme(theme) {
    applyTheme(theme)
    try {
        localStorage.setItem("theme", theme)
    } catch {
        // Storage is blocked: the theme still works until the app is closed.
    }
}

function vibrate(type) {
    if (inTelegram && tg.isVersionAtLeast("6.1")) tg.HapticFeedback.notificationOccurred(type)
}

function askToConfirm(text) {
    if (inTelegram && tg.isVersionAtLeast("6.2")) {
        return new Promise((resolve) => tg.showConfirm(text, resolve))
    }
    return Promise.resolve(confirm(text))
}

// The bot can only send reminders if the person allows messages from it.
function askToAllowMessages() {
    if (!inTelegram || !tg.isVersionAtLeast("6.9")) return
    if (!tg.initDataUnsafe.user?.allows_write_to_pm) tg.requestWriteAccess()
}

// ---------- API ----------

async function api(method, path, body) {
    let response
    try {
        response = await fetch(`/api${path}`, {
            method,
            headers: {
                "Content-Type": "application/json",
                Authorization: `tma ${tg?.initData ?? ""}`,
            },
            body: body && JSON.stringify(body),
        })
    } catch {
        throw new Error("No connection. Check your internet and try again")
    }
    const data = await response.json().catch(() => null)
    if (!response.ok) throw new Error(data?.error ?? "The server had a problem. Try again")
    return data
}

// ---------- Dates ----------

const timeFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" })
const dateFormat = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" })

function startOfDay(offset) {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime() / 1000
}

function dueText(task) {
    if (task.due_at === null) return "No due date"
    const date = new Date(task.due_at * 1000)
    const time = timeFormat.format(date)
    if (task.due_at >= startOfDay(0) && task.due_at < startOfDay(1)) return `Today at ${time}`
    if (task.due_at >= startOfDay(1) && task.due_at < startOfDay(2)) return `Tomorrow at ${time}`
    return `${dateFormat.format(date)} at ${time}`
}

// ---------- Screen ----------

function element(tag, className, text) {
    const node = document.createElement(tag)
    node.className = className
    if (text !== undefined) node.textContent = text
    return node
}

const ICONS = {
    check: "m5 12.5 4.5 4.5L19 7.5",
    edit: "M4 20h4L19 9l-4-4L4 16v4ZM13 7l4 4",
    delete: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
}

function iconButton(name, label, onClick) {
    const button = element("button", `icon ${name}`)
    button.type = "button"
    button.setAttribute("aria-label", label)
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
    svg.setAttribute("viewBox", "0 0 24 24")
    svg.setAttribute("aria-hidden", "true")
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path")
    path.setAttribute("d", ICONS[name])
    svg.append(path)
    button.append(svg)
    button.addEventListener("click", () => onClick(button))
    return button
}

function taskCard(task) {
    const card = element("li", `card p${task.priority}`)

    const check = iconButton("check", `Done: ${task.title}`, () => {
        check.setAttribute("aria-pressed", !task.done)
        setDone(task, !task.done, check)
    })
    check.setAttribute("aria-pressed", Boolean(task.done))

    const text = element("div", "text")
    const priority = ["", "High", "Medium", "Low"][task.priority]
    const late = !task.done && task.due_at !== null && task.due_at * 1000 <= Date.now()
    text.append(
        element("span", "name", task.title),
        element("span", "visually-hidden", `, ${priority} priority, `),
        element("span", "when", late ? `Overdue: ${dueText(task)}` : dueText(task)),
    )

    card.append(
        check,
        text,
        iconButton("edit", `Edit: ${task.title}`, () => openSheet(task)),
        iconButton("delete", `Delete: ${task.title}`, (button) => deleteTask(task, button)),
    )
    return card
}

function showNotice(title, text, retry = false) {
    $("noticeTitle").textContent = title
    $("noticeText").textContent = text
    $("retry").hidden = !retry
    $("notice").hidden = false
}

function render() {
    const openTasks = tasks.filter((task) => !task.done)
    const doneTasks = tasks.filter((task) => task.done)

    if (openTasks.length) $("notice").hidden = true
    else if (doneTasks.length) showNotice("All done", "Press Add task to plan something new.")
    else showNotice("No tasks yet", "Press Add task to create your first one.")

    $("openList").replaceChildren(...openTasks.map(taskCard))
    $("doneGroup").hidden = !doneTasks.length
    $("doneList").replaceChildren(...doneTasks.map(taskCard))
    $("addBar").hidden = false
}

async function loadTasks() {
    tasks = await api("GET", "/tasks")
    render()
}

async function start() {
    $("retry").hidden = true
    try {
        await loadTasks()
    } catch (error) {
        showNotice("Could not load your tasks", error.message, true)
    }
}

function showToast(text, undo) {
    clearTimeout(toastTimer)
    $("toastText").textContent = text
    $("toastUndo").hidden = !undo
    $("toastUndo").onclick = () => {
        $("toast").hidden = true
        undo()
    }
    $("toast").hidden = false
    toastTimer = setTimeout(() => { $("toast").hidden = true }, 6000)
}

async function setDone(task, done, button) {
    if (button) button.disabled = true
    try {
        await api("PUT", `/tasks/${task.id}`, { ...task, done })
        await loadTasks()
        vibrate("success")
        if (done) showToast("Marked done", () => setDone(task, false))
        else $("toast").hidden = true
    } catch (error) {
        render() // put the check mark back as it was
        showToast(error.message)
    }
}

async function deleteTask(task, button) {
    if (!(await askToConfirm("Delete this task? You cannot undo this."))) return
    button.disabled = true
    try {
        await api("DELETE", `/tasks/${task.id}`)
        await loadTasks()
        showToast("Task deleted")
    } catch (error) {
        button.disabled = false
        showToast(error.message)
    }
}

// ---------- Add and edit sheet ----------

const pad = (number) => String(number).padStart(2, "0")

function updateDateFields() {
    const hasDate = Boolean($("dueDate").value)
    $("dueTime").disabled = !hasDate
    $("remind").disabled = !hasDate
    $("remindHint").hidden = hasDate
    if (hasDate && !$("dueTime").value) $("dueTime").value = "09:00"
    if (!hasDate) {
        $("dueTime").value = ""
        $("remind").value = ""
    }
}

function showFormError(text, titleIsWrong = false) {
    $("formError").textContent = text
    $("title").setAttribute("aria-invalid", titleIsWrong)
}

function openSheet(task = null) {
    editing = task
    $("taskForm").reset()
    showFormError("")
    $("sheetTitle").textContent = task ? "Edit task" : "Add task"
    $("saveButton").textContent = task ? "Save changes" : "Add task"

    if (task) {
        $("title").value = task.title
        $("description").value = task.description ?? ""
        document.querySelector(`input[name=priority][value="${task.priority}"]`).checked = true
        if (task.due_at !== null) {
            const due = new Date(task.due_at * 1000)
            $("dueDate").value = `${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}`
            $("dueTime").value = `${pad(due.getHours())}:${pad(due.getMinutes())}`
        }
        $("remind").value = task.remind_before ?? ""
    }
    updateDateFields()
    $("sheet").showModal()
    if (!task) $("title").focus()
    if (inTelegram && tg.isVersionAtLeast("6.1")) tg.BackButton.show()
}

async function runFromSheet(button, action) {
    button.disabled = true
    try {
        await action()
    } catch (error) {
        showFormError(error.message)
        vibrate("error")
        return
    } finally {
        button.disabled = false
    }
    $("sheet").close()
    start()
}

$("taskForm").addEventListener("submit", (event) => {
    event.preventDefault()
    const title = $("title").value.trim()
    if (!title) {
        showFormError("Enter a title", true)
        $("title").focus()
        return
    }
    showFormError("")

    const date = $("dueDate").value
    const remind = $("remind").value
    const task = {
        title,
        description: $("description").value.trim() || null,
        priority: Number(document.querySelector("input[name=priority]:checked").value),
        due_at: date ? Math.floor(new Date(`${date}T${$("dueTime").value || "09:00"}`).getTime() / 1000) : null,
        remind_before: date && remind !== "" ? Number(remind) : null,
        done: Boolean(editing?.done),
    }
    if (task.remind_before !== null) askToAllowMessages()

    runFromSheet($("saveButton"), async () => {
        if (editing) await api("PUT", `/tasks/${editing.id}`, task)
        else await api("POST", "/tasks", task)
        vibrate("success")
    })
})

$("sheet").addEventListener("close", () => {
    if (inTelegram && tg.isVersionAtLeast("6.1")) tg.BackButton.hide()
})
$("closeSheet").addEventListener("click", () => $("sheet").close())
$("dueDate").addEventListener("change", updateDateFields)
$("addButton").addEventListener("click", () => openSheet())
$("themeLight").addEventListener("click", () => chooseTheme("light"))
$("themeDark").addEventListener("click", () => chooseTheme("dark"))
$("retry").addEventListener("click", start)

// ---------- Start ----------

applyTheme(savedTheme())
if (inTelegram || isLocal) {
    if (inTelegram) {
        tg.ready()
        tg.expand()
        if (tg.isVersionAtLeast("6.1")) tg.BackButton.onClick(() => $("sheet").close())
    }
    start()
    // Show changes made from the bot, and move tasks that became overdue.
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden && !$("sheet").open) loadTasks().catch(() => {})
    })
} else {
    showNotice("Open this in Telegram", "Your tasks are linked to your Telegram account. Open the bot and press Tasks.")
}
