const tg = window.Telegram?.WebApp
const inTelegram = Boolean(tg?.initData)
const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname)
const $ = (id) => document.getElementById(id)

const canUseApi = inTelegram || isLocal

let tasks = []
let loaded = false
let editing = null // the task open in the sheet, or null when adding
let toastTimer
let notice = { title: "loading", text: null, retry: false }
let language = "en"

// ---------- Saved settings ----------

function readSetting(name) {
    try {
        return localStorage.getItem(name)
    } catch {
        return null
    }
}

function saveSetting(name, value) {
    try {
        localStorage.setItem(name, value)
    } catch {
        // Storage is blocked: the setting still works until the app is closed.
    }
}

// ---------- Language ----------

const t = (key, ...values) => {
    const text = TEXTS[language][key]
    return typeof text === "function" ? text(...values) : text
}

function firstLanguage() {
    const wanted = [readSetting("language"), tg?.initDataUnsafe?.user?.language_code, navigator.language]
    for (const code of wanted) {
        const short = code?.slice(0, 2).toLowerCase()
        if (Object.hasOwn(TEXTS, short ?? "")) return short
    }
    return "en"
}

function applyLanguage(code) {
    language = code
    document.documentElement.lang = code
    $("language").value = code
    $("languageCode").textContent = code.toUpperCase()
    for (const node of document.querySelectorAll("[data-text]")) node.textContent = t(node.dataset.text)
    for (const node of document.querySelectorAll("[data-label]")) node.setAttribute("aria-label", t(node.dataset.label))
    $("toast").hidden = true
    renderNotice()
}

// The server needs the language too, because the bot writes the reminders.
let sendingLanguage = false

async function sendLanguage() {
    // Several Telegram accounts can share one device, so remember it for each of them.
    const setting = `sentLanguage:${tg?.initDataUnsafe?.user?.id ?? "local"}`
    if (sendingLanguage) return
    sendingLanguage = true
    try {
        // One at a time, until the server has the last choice.
        while (readSetting(setting) !== language) {
            const code = language
            await api("PUT", "/language", { lang: code })
            saveSetting(setting, code)
            if (readSetting(setting) !== code) break // storage is blocked
        }
    } catch {
        // It is sent again the next time the app opens.
    } finally {
        sendingLanguage = false
    }
}

function chooseLanguage(code) {
    applyLanguage(code)
    saveSetting("language", code)
    if (!canUseApi) return
    if (loaded) render()
    sendLanguage()
}

// ---------- Telegram ----------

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
    saveSetting("theme", theme)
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
    if (tg.initDataUnsafe.user?.allows_write_to_pm) return
    tg.requestWriteAccess((allowed) => {
        if (!allowed) showToast(t("messagesOff"))
    })
}

// ---------- API ----------

function apiError(key) {
    const known = Object.hasOwn(TEXTS.en, key) ? key : "errorServer"
    return Object.assign(new Error(t(known)), { key: known })
}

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
        throw apiError("errorNetwork")
    }
    if (!response.ok) throw apiError(`error${response.status}`)
    return response.json()
}

// ---------- Dates ----------

const pad = (number) => String(number).padStart(2, "0")

function formatDate(date) {
    if (language === "uz") return `${UZ_DAYS[date.getDay()]}, ${date.getDate()}-${UZ_MONTHS[date.getMonth()]}`
    const locale = language === "ru" ? "ru-RU" : "en-GB"
    return date.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" })
}

function startOfDay(offset) {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime() / 1000
}

function dueText(task) {
    if (task.due_at === null) return t("noDate")
    const date = new Date(task.due_at * 1000)
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
    if (task.due_at >= startOfDay(0) && task.due_at < startOfDay(1)) return t("today", time)
    if (task.due_at >= startOfDay(1) && task.due_at < startOfDay(2)) return t("tomorrow", time)
    return t("onDate", formatDate(date), time)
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

    const check = iconButton("check", `${t("markDone")}: ${task.title}`, () => {
        check.setAttribute("aria-pressed", !task.done)
        setDone(task, !task.done, check)
    })
    check.setAttribute("aria-pressed", Boolean(task.done))

    const text = element("div", "text")
    const late = !task.done && task.due_at !== null && task.due_at * 1000 <= Date.now()
    text.append(
        element("span", "name", task.title),
        element("span", "visually-hidden", `, ${t("priority")}: ${t(`priority${task.priority}`)}, `),
        element("span", "when", late ? t("overdue", dueText(task)) : dueText(task)),
    )

    card.append(
        check,
        text,
        iconButton("edit", `${t("edit")}: ${task.title}`, () => openSheet(task)),
        iconButton("delete", `${t("delete")}: ${task.title}`, (button) => deleteTask(task, button)),
    )
    return card
}

function renderNotice() {
    $("noticeTitle").textContent = t(notice.title)
    $("noticeText").textContent = notice.text ? t(notice.text) : ""
    $("retry").hidden = !notice.retry
}

// title and text are keys from texts.js
function showNotice(title, text, retry = false) {
    notice = { title, text, retry }
    renderNotice()
    $("notice").hidden = false
}

function render() {
    const openTasks = tasks.filter((task) => !task.done)
    const doneTasks = tasks.filter((task) => task.done)

    if (openTasks.length) $("notice").hidden = true
    else if (doneTasks.length) showNotice("allDone", "allDoneHint")
    else showNotice("noTasks", "noTasksHint")

    $("openList").replaceChildren(...openTasks.map(taskCard))
    $("doneGroup").hidden = !doneTasks.length
    $("doneList").replaceChildren(...doneTasks.map(taskCard))
    $("addBar").hidden = false
}

let lastLoad = 0

async function loadTasks() {
    const thisLoad = ++lastLoad
    const fresh = await api("GET", "/tasks")
    if (thisLoad !== lastLoad) return // a newer request is on its way
    tasks = fresh
    loaded = true
    render()
}

async function start() {
    $("retry").hidden = true
    try {
        await loadTasks()
    } catch (error) {
        showNotice("loadFailed", error.key, true)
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
        if (done) showToast(t("markedDone"), () => setDone(task, false))
        else $("toast").hidden = true
    } catch (error) {
        render() // put the check mark back as it was
        showToast(error.message)
    }
}

async function deleteTask(task, button) {
    if (!(await askToConfirm(t("confirmDelete")))) return
    button.disabled = true
    try {
        await api("DELETE", `/tasks/${task.id}`)
        await loadTasks()
        showToast(t("deleted"))
    } catch (error) {
        button.disabled = false
        showToast(error.message)
    }
}

// ---------- Add and edit sheet ----------

// 09:00, or the next full hour if that has passed today.
function defaultTime(date) {
    const now = new Date()
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
    if (date !== today || now.getHours() < 9) return "09:00"
    return now.getHours() === 23 ? "23:59" : `${pad(now.getHours() + 1)}:00`
}

function updateDateFields() {
    const hasDate = Boolean($("dueDate").value)
    $("dueTime").disabled = !hasDate
    $("remind").disabled = !hasDate
    $("remindHint").hidden = hasDate
    if (hasDate && !$("dueTime").value) $("dueTime").value = defaultTime($("dueDate").value)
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
    $("sheetTitle").textContent = t(task ? "editTask" : "addTask")
    $("saveButton").textContent = t(task ? "save" : "addTask")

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
        showFormError(t("enterTitle"), true)
        $("title").focus()
        return
    }
    showFormError("")

    const date = $("dueDate").value
    const remind = $("remind").value
    const dueAt = date ? Math.floor(new Date(`${date}T${$("dueTime").value || defaultTime(date)}`).getTime() / 1000) : null
    // A half-typed date reads as empty, and would be lost without a word.
    if ($("dueDate").validity.badInput || $("dueTime").validity.badInput || $("dueDate").validity.rangeOverflow || Number.isNaN(dueAt)) {
        showFormError(t("wrongDate"))
        return
    }
    if (date && remind !== "" && dueAt * 1000 <= Date.now() && dueAt !== editing?.due_at) {
        showFormError(t("pastReminder"))
        return
    }
    const task = {
        title,
        description: $("description").value.trim() || null,
        priority: Number(document.querySelector("input[name=priority]:checked").value),
        due_at: dueAt,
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
$("language").addEventListener("change", () => chooseLanguage($("language").value))
$("retry").addEventListener("click", start)

// ---------- Start ----------

applyTheme(readSetting("theme") === "dark" ? "dark" : "light")
applyLanguage(firstLanguage())
if (canUseApi) {
    if (inTelegram) {
        tg.ready()
        tg.expand()
        // Scrolling down the list or the form must not close the app.
        if (tg.isVersionAtLeast("7.7")) tg.disableVerticalSwipes()
        if (tg.isVersionAtLeast("6.1")) tg.BackButton.onClick(() => $("sheet").close())
    }
    start()
    sendLanguage()
    // Show changes made from the bot, and move tasks that became overdue.
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden && !$("sheet").open) loadTasks().catch(() => {})
    })
} else {
    showNotice("openInTelegram", "openInTelegramHint")
}
