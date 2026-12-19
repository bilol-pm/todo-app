const tg = window.Telegram?.WebApp
const inTelegram = Boolean(tg?.initData)
const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname)
const $ = (id) => document.getElementById(id)

let tasks = []
let editing = null // the task open in the sheet, or null when adding
let toastTimer

// ---------- Telegram ----------

function applyTheme() {
    const systemDark = matchMedia("(prefers-color-scheme: dark)").matches
    const dark = inTelegram ? tg.colorScheme === "dark" : systemDark
    document.documentElement.dataset.theme = dark ? "dark" : "light"
    if (inTelegram && tg.isVersionAtLeast("6.1")) {
        tg.setHeaderColor(tg.isVersionAtLeast("6.9") ? "#ffb41f" : "bg_color")
        tg.setBackgroundColor(dark ? "#1e1731" : "#eceaf4")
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

function groupOf(task) {
    if (task.due_at === null) return "No date"
    if (task.due_at * 1000 <= Date.now()) return "Overdue"
    if (task.due_at < startOfDay(1)) return "Today"
    if (task.due_at < startOfDay(2)) return "Tomorrow"
    return "Later"
}

function dueText(task) {
    if (task.due_at === null) return ""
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

function taskRow(task) {
    const row = element("li", `task p${task.priority}`)
    if (task.done) row.classList.add("done")

    const check = element("button", "check")
    check.type = "button"
    check.setAttribute("aria-label", `${task.done ? "Mark not done" : "Mark done"}: ${task.title}`)
    check.addEventListener("click", () => setDone(task, !task.done, check))

    const open = element("button", "open")
    open.type = "button"
    open.append(element("span", "name", task.title))
    const priority = ["", "High", "Medium", "Low"][task.priority]
    open.append(element("span", "visually-hidden", `${priority} priority`))
    const when = dueText(task)
    if (when && !task.done) open.append(element("span", "when", when))
    open.addEventListener("click", () => openSheet(task))

    row.append(check, open)
    return row
}

function showTop(title, info, { actions = false, retry = false } = {}) {
    $("nextTitle").textContent = title
    $("nextInfo").textContent = info
    $("nextActions").hidden = !actions
    $("retry").hidden = !retry
}

function render() {
    // The server sends tasks in smart order, so the first open one is next.
    const openTasks = tasks.filter((task) => !task.done)
    const doneTasks = tasks.filter((task) => task.done)
    const [next, ...rest] = openTasks

    if (next) {
        const when = dueText(next) || "No due date"
        showTop(next.title, groupOf(next) === "Overdue" ? `Overdue: ${when}` : when, { actions: true })
    } else {
        showTop("Nothing to do", "Add a task and the most urgent one will show up here.")
    }

    $("groups").replaceChildren()
    for (const name of ["Overdue", "Today", "Tomorrow", "Later", "No date"]) {
        const items = rest.filter((task) => groupOf(task) === name)
        if (!items.length) continue
        const section = element("section", name === "Overdue" ? "group late" : "group")
        const list = element("ul", "tasks")
        list.append(...items.map(taskRow))
        section.append(element("h2", "", name), list)
        $("groups").append(section)
    }

    $("doneGroup").hidden = !doneTasks.length
    $("doneSummary").textContent = `Done (${doneTasks.length})`
    $("doneList").replaceChildren(...doneTasks.map(taskRow))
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
        showTop("Could not load your tasks", error.message, { retry: true })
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
        showToast(error.message)
    } finally {
        if (button) button.disabled = false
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
    $("deleteButton").hidden = !task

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

$("deleteButton").addEventListener("click", async () => {
    if (!(await askToConfirm("Delete this task? You cannot undo this."))) return
    runFromSheet($("deleteButton"), () => api("DELETE", `/tasks/${editing.id}`))
})

$("sheet").addEventListener("close", () => {
    if (inTelegram && tg.isVersionAtLeast("6.1")) tg.BackButton.hide()
})
$("closeSheet").addEventListener("click", () => $("sheet").close())
$("dueDate").addEventListener("change", updateDateFields)
$("addButton").addEventListener("click", () => openSheet())
$("nextDone").addEventListener("click", () => setDone(tasks[0], true, $("nextDone")))
$("nextEdit").addEventListener("click", () => openSheet(tasks[0]))
$("retry").addEventListener("click", start)

// ---------- Start ----------

applyTheme()
if (inTelegram || isLocal) {
    if (inTelegram) {
        tg.ready()
        tg.expand()
        tg.onEvent("themeChanged", applyTheme)
        if (tg.isVersionAtLeast("6.1")) tg.BackButton.onClick(() => $("sheet").close())
    }
    start()
    // Show changes made from the bot, and move tasks that became overdue.
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden && !$("sheet").open) loadTasks().catch(() => {})
    })
} else {
    showTop("Open this in Telegram", "Your tasks are linked to your Telegram account. Open the bot and press Tasks.")
}
