import { initializeApp, deleteApp } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut, createUserWithEmailAndPassword } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js";
import { collection,doc,setDoc,addDoc,getDocs,onSnapshot,runTransaction,deleteDoc,serverTimestamp,Timestamp } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/12.0.0/firebase-functions.js";
import { auth,db,functions,firebaseConfig } from "./firebase.js";
const TEACHER_UID="lwC5kkGoomRsKINiWRVwEVGd0J03";

const $ = (id) => document.getElementById(id);
const statuses = new Map([
  ["pending", "Bekliyor"], ["submitted", "Onay bekliyor"], ["approved", "Onaylandı"],
  ["revision", "Düzeltme istendi"], ["skipped", "Geçildi"]
]);
const taskCollection = collection(db, "gorevler");
let students = [];
let tasks = [];
let stopTasks;
let revisionTaskId;
const pendingActions = new Set();
const notificationResults = new Map();
const reviewDialog = $("revisionDialog");

function msg(id, text, type = "") {
  const element = $(id);
  element.textContent = text;
  element.className = type ? "message " + type : "message";
}

function esc(value = "") {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;"
  })[character]);
}

function localDay(date = new Date()) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return [date.getFullYear(), month, day].join("-");
}

function displayDay(day) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day.split("-").reverse().join(".") : day || "Tarih yok";
}

function statusOf(task) {
  return statuses.has(task.status) ? task.status : "pending";
}

$("taskDate").value = $("filterDate").value = localDay();

onAuthStateChanged(auth, async (user) => {
  stopTasks?.();
  if (!user || user.uid !== TEACHER_UID) {
    location.replace("gorev-giris.html");
    return;
  }
  $("teacherEmail").textContent = user.email;
  try {
    await loadUsers();
  } catch (error) {
    msg("panelMsg", "Hesap listesi yüklenemedi: " + error.message, "error");
  }
  stopTasks = onSnapshot(taskCollection, (snapshot) => {
    tasks = snapshot.docs.map((entry) => ({ ...entry.data(), id: entry.id }));
    renderTasks();
    if (!$("taskOrder").dataset.manual) setNextOrder();
  }, (error) => {
    msg("panelMsg", "Görev listesi yenilenemedi: " + error.message, "error");
    for (const id of ["reviewList", "tasksList"]) {
      $(id).innerHTML = '<div class="notice">Görev listesi alınamadı.</div>';
    }
  });
});

$("logoutBtn").onclick = async () => {
  await signOut(auth);
  location.replace("gorev-giris.html");
};

async function loadUsers() {
  const snapshot = await getDocs(collection(db, "users"));
  const accounts = snapshot.docs.map((entry) => ({ ...entry.data(), id: entry.id }));
  students = accounts.filter((account) => account.role === "student")
    .sort((a, b) => (a.name || a.email || "").localeCompare(b.name || b.email || "", "tr"));
  const parents = accounts.filter((account) => account.role === "parent");
  $("studentCount").textContent = students.length;
  $("parentCount").textContent = parents.length;

  for (const id of ["taskStudent", "parentStudent", "filterStudent"]) {
    const select = $(id);
    const currentValue = select.value;
    select.replaceChildren(new Option(id === "filterStudent" ? "Tüm öğrenciler" : "Öğrenci seçin", ""));
    for (const student of students) {
      select.add(new Option([student.name, student.email].filter(Boolean).join(" — "), student.id));
    }
    if (students.some((student) => student.id === currentValue)) select.value = currentValue;
  }

  $("studentsList").innerHTML = students.map((student) => [
    '<div class="item"><strong>', esc(student.name || student.email), '</strong>',
    '<div class="muted">', esc(student.email), '</div>',
    '<div class="item-actions"><span class="badge">', student.active === false ? "Pasif" : "Aktif",
    '</span><button class="btn secondary" type="button" data-student="', esc(student.id),
    '">Görevlerini Gör</button></div></div>'
  ].join("")).join("") || '<div class="notice">Henüz öğrenci yok.</div>';

  $("parentsList").innerHTML = parents.map((parent) => {
    const student = students.find((entry) => entry.id === parent.studentId);
    return [
      '<div class="item"><strong>', esc(parent.name || parent.email), '</strong>',
      '<div class="muted">', esc(parent.email), '</div><div class="muted">Öğrenci: ',
      esc(student?.name || parent.studentName || "Bağlantı yok"), '</div></div>'
    ].join("");
  }).join("") || '<div class="notice">Henüz veli hesabı yok.</div>';
}

function renderSubmission(value) {
  return String(value || "").split(/(https?:\/\/[^\s<>"']+)/gi).map((part, index) => {
    if (index % 2) {
      try {
        const url = new URL(part);
        if (url.protocol === "https:" || url.protocol === "http:") {
          return '<a href="' + esc(url.href) + '" target="_blank" rel="noopener noreferrer">' + esc(part) + '</a>';
        }
      } catch {
        return esc(part);
      }
    }
    return esc(part);
  }).join("");
}

function taskButton(task, action, label, style = "secondary") {
  return '<button class="btn ' + style + '" type="button" data-action="' + action
    + '" data-task="' + esc(task.id) + '"' + (pendingActions.has(task.id) ? " disabled" : "")
    + '>' + label + '</button>';
}

function taskCard(task, reviewOnly = false) {
  const status = statusOf(task);
  const schedule = [task.startTime, task.endTime].filter(Boolean).join("–");
  const approvalActions = status === "submitted"
    ? taskButton(task, "approve", "Onayla", "success") + taskButton(task, "revision", "Düzeltme İste")
    : "";
  const notification = reviewOnly ? undefined : notificationResults.get(task.id);
  const otherActions = reviewOnly ? "" : [
    taskButton(task, "copy", "Kopyala"),
    status === "pending" && !notification?.delivered
      ? taskButton(task, "notify", "Bildirimi Tekrar Gönder") : "",
    task.unlockedOverride === true ? "" : taskButton(task, "unlock", "Kilidi Aç"),
    status === "skipped" ? "" : taskButton(task, "skip", "Görevi Geç"),
    taskButton(task, "delete", "Sil", "danger")
  ].join("");
  return [
    '<article class="item"><div class="item-head"><div><h3>', esc(task.title || task.baslik || "Görev"),
    '</h3><div class="muted">', esc(task.studentName || task.studentEmail), '</div></div>',
    '<span class="badge ', status, '">', statuses.get(status), '</span></div>',
    '<div class="meta"><span>', esc(displayDay(task.date)), '</span>',
    schedule ? "<span>" + esc(schedule) + "</span>" : "",
    '<span>Sıra ', esc(task.order || 1), '</span></div>',
    !reviewOnly && task.description ? '<p class="muted submission">' + esc(task.description) + "</p>" : "",
    task.submissionText ? '<div class="notice"><strong>Öğrenci teslimi</strong><div class="submission">'
      + renderSubmission(task.submissionText) + "</div></div>"
      : status === "submitted" ? '<div class="notice">Teslim açıklaması bulunamadı.</div>' : "",
    task.teacherNote ? '<p class="muted">Öğretmen notu: ' + esc(task.teacherNote) + '</p>' : "",
    '<div class="item-actions">', approvalActions, otherActions, '</div>',
    notification ? '<div class="message ' + notification.type + '" role="status">'
      + esc(notification.text) + '</div>' : "",
    '</article>'
  ].join("");
}

function renderTasks() {
  const today = localDay();
  const submitted = tasks.filter((task) => statusOf(task) === "submitted")
    .sort((a, b) => (a.submittedAt?.seconds || 0) - (b.submittedAt?.seconds || 0));
  $("todayCount").textContent = tasks.filter((task) => task.date === today).length;
  $("reviewCount").textContent = submitted.length;
  $("approvedCount").textContent = tasks.filter((task) => task.status === "approved").length;
  $("skippedCount").textContent = tasks.filter((task) => task.status === "skipped").length;
  $("reviewList").innerHTML = submitted.map((task) => taskCard(task, true)).join("")
    || '<div class="notice">Onay bekleyen teslim yok.</div>';

  const dayMode = $("filterDay").value;
  const day = dayMode === "today" ? today : dayMode === "date" ? $("filterDate").value : "";
  const student = $("filterStudent").value;
  const status = $("filterStatus").value;
  $("customDay").hidden = dayMode !== "date";
  const visible = tasks.filter((task) =>
    (!day || task.date === day) && (!student || task.studentId === student)
    && (!status || statusOf(task) === status)
  ).sort((a, b) =>
    String(b.date || "").localeCompare(String(a.date || ""))
    || Number(a.order || 0) - Number(b.order || 0)
    || String(a.startTime || "").localeCompare(String(b.startTime || ""))
  );
  $("taskResult").textContent = visible.length + " görev";
  $("tasksList").innerHTML = visible.map((task) => taskCard(task)).join("")
    || '<div class="notice">Bu seçimde görev yok.</div>';
}

for (const id of ["filterDay", "filterDate", "filterStudent", "filterStatus"]) {
  $(id).addEventListener("change", renderTasks);
}

$("studentsList").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-student]");
  if (!button) return;
  $("filterStudent").value = button.dataset.student;
  $("filterDay").value = "all";
  $("filterStatus").value = "";
  renderTasks();
  $("tasks").scrollIntoView();
  $("filterStudent").focus({ preventScroll: true });
});

function nextOrder(studentId, date) {
  return tasks.reduce((greatest, task) => {
    if (task.studentId !== studentId || task.date !== date) return greatest;
    return Math.max(greatest, Number(task.order) || 0);
  }, 0) + 1;
}

function setNextOrder() {
  $("taskOrder").value = nextOrder($("taskStudent").value, $("taskDate").value);
}

for (const id of ["taskStudent", "taskDate"]) {
  $(id).addEventListener("change", () => {
    delete $("taskOrder").dataset.manual;
    setNextOrder();
  });
}
$("taskOrder").addEventListener("input", () => { $("taskOrder").dataset.manual = "true"; });

function copyTask(task) {
  $("taskStudent").value = task.studentId || "";
  $("taskTitle").value = task.title || task.baslik || "";
  $("taskDescription").value = task.description || "";
  $("taskDate").value = task.date && task.date >= localDay() ? task.date : localDay();
  $("taskStart").value = task.startTime || "";
  $("taskEnd").value = task.endTime || "";
  $("taskApproval").checked = task.requiresApproval !== false;
  delete $("taskOrder").dataset.manual;
  setNextOrder();
  msg("taskMsg", "Görev forma kopyalandı. Bilgileri kontrol edip kaydedin.");
  $("newTask").scrollIntoView();
  $("taskTitle").focus({ preventScroll: true });
}

async function notifyTask(taskId) {
  try {
    const result = await httpsCallable(functions, "gorevBildirimiGonder")({ taskId });
    const counts = [result.data?.studentResult, result.data?.parentResult];
    const delivered = counts.reduce((total, count) => total + Number(count?.successCount || 0), 0);
    const failed = counts.reduce((total, count) => total + Number(count?.failureCount || 0), 0);
    const messages = [];
    if (delivered) messages.push("Bildirim " + delivered + " cihaza gönderildi.");
    if (failed) messages.push(failed + " cihaza bildirim gönderilemedi.");
    if (!messages.length) messages.push("Aktif bildirim cihazı bulunamadı.");
    return { text: messages.join(" "), type: failed || !delivered ? "error" : "success", delivered };
  } catch (error) {
    const code = error.code?.replace(/^functions\//, "") || "unknown";
    const text = code === "internal" || code === "unavailable"
      ? "Bildirim sunucusu yanıt veremedi (" + code + ")."
      : "Bildirim gönderilemedi (" + code + "): " + error.message;
    return { text, type: "error", delivered: 0 };
  }
}

async function sendTaskNotification(taskId) {
  pendingActions.add(taskId);
  notificationResults.set(taskId, { text: "Bildirim gönderiliyor…", type: "" });
  renderTasks();
  try {
    const result = await notifyTask(taskId);
    notificationResults.set(taskId, result);
    return result;
  } finally {
    pendingActions.delete(taskId);
    renderTasks();
  }
}

$("taskForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const saveButton = form.querySelector('button[type="submit"]');
  if (saveButton.disabled) return;
  const student = students.find((entry) => entry.id === $("taskStudent").value);
  const title = $("taskTitle").value.trim();
  const date = $("taskDate").value;
  const start = $("taskStart").value;
  const end = $("taskEnd").value;
  const order = Number($("taskOrder").value);
  if (!student || !title) {
    msg("taskMsg", "Öğrenci seçin ve görev başlığını yazın.", "error");
    return;
  }
  if (end <= start || !Number.isInteger(order) || order < 1) {
    msg("taskMsg", "Bitiş başlangıçtan sonra olmalı. Sıra için pozitif bir tam sayı girin.", "error");
    return;
  }
  saveButton.disabled = true;
  msg("taskMsg", "Görev kaydediliyor…");
  try {
    const record = {
      studentId: student.id, studentName: student.name || student.email || "",
      studentEmail: student.email || "", title, description: $("taskDescription").value.trim(),
      date, startTime: start, endTime: end, order,
      startAt: Timestamp.fromDate(new Date(date + "T" + start + ":00")),
      endAt: Timestamp.fromDate(new Date(date + "T" + end + ":00")),
      requiresApproval: $("taskApproval").checked, status: "pending", unlockedOverride: false,
      teacherNote: "", createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    };
    const reference = await addDoc(taskCollection, record);
    $("taskTitle").value = "";
    $("taskDescription").value = "";
    delete $("taskOrder").dataset.manual;
    $("taskOrder").value = Math.max(nextOrder(student.id, date), order + 1);
    msg("taskMsg", "Görev kaydedildi. Bildirim gönderiliyor…", "success");
    const notification = await sendTaskNotification(reference.id);
    msg("taskMsg", "Görev kaydedildi. " + notification.text, notification.type);
    $("taskTitle").focus({ preventScroll: true });
  } catch (error) {
    msg("taskMsg", "Görev kaydedilemedi: " + error.message, "error");
  } finally {
    saveButton.disabled = false;
  }
});

const actionMessages = {
  approve: "Teslim onaylandı.", revision: "Düzeltme isteği kaydedildi.",
  skip: "Görev geçildi.", unlock: "Görevin kilidi açıldı.", delete: "Görev silindi."
};

async function applyAction(task, action, note = "") {
  if (pendingActions.has(task.id)) return false;
  if (action === "delete" && !confirm('"' + (task.title || task.baslik) + '" görevini kalıcı olarak silmek istiyor musunuz?')) {
    return false;
  }
  pendingActions.add(task.id);
  renderTasks();
  const reference = doc(taskCollection, task.id);
  try {
    if (action === "delete") {
      await deleteDoc(reference);
    } else {
      await runTransaction(db, async (transaction) => {
        const current = await transaction.get(reference);
        if (!current.exists()) throw new Error("Görev artık bulunamıyor.");
        const patch = { updatedAt: serverTimestamp() };
        if (action === "approve" || action === "revision") {
          if (current.data().status !== "submitted") throw new Error("Teslimin durumu değişti. Listeyi tekrar kontrol edin.");
          if (action === "approve") {
            patch.status = "approved";
            patch.approvedAt = serverTimestamp();
          } else {
            patch.status = "revision";
            patch.teacherNote = note;
          }
        }
        if (action === "unlock") patch.unlockedOverride = true;
        if (action === "skip") Object.assign(patch, { status: "skipped", unlockedOverride: true });
        transaction.update(reference, patch);
      });
    }
    msg("panelMsg", actionMessages[action], "success");
    return true;
  } catch (error) {
    msg(action === "revision" ? "revisionMsg" : "panelMsg", "İşlem tamamlanamadı: " + error.message, "error");
    return false;
  } finally {
    pendingActions.delete(task.id);
    renderTasks();
  }
}

for (const id of ["reviewList", "tasksList"]) {
  $(id).addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const task = tasks.find((entry) => entry.id === button.dataset.task);
    if (!task) return;
    const { action } = button.dataset;
    if (action === "copy") {
      copyTask(task);
    } else if (action === "notify") {
      if (statusOf(task) === "pending" && !pendingActions.has(task.id)
          && !notificationResults.get(task.id)?.delivered) {
        void sendTaskNotification(task.id);
      }
    } else if (action === "revision") {
      revisionTaskId = task.id;
      $("revisionNote").value = "";
      msg("revisionMsg", "");
      reviewDialog.showModal();
    } else {
      void applyAction(task, action);
    }
  });
}

$("cancelRevision").addEventListener("click", () => reviewDialog.close());
$("revisionForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  const note = $("revisionNote").value.trim();
  if (!note) {
    $("revisionNote").focus();
    return;
  }
  const task = tasks.find((entry) => entry.id === revisionTaskId);
  if (!task) {
    reviewDialog.close();
    msg("panelMsg", "Görev artık bulunamıyor.", "error");
    return;
  }
  button.disabled = true;
  try {
    if (await applyAction(task, "revision", note)) reviewDialog.close();
  } finally {
    button.disabled = false;
  }
});

async function createAccount({email,password,data,label}){
 const secondary=initializeApp(firebaseConfig,label+"-"+Date.now());const secondaryAuth=getAuth(secondary);
 try{const c=await createUserWithEmailAndPassword(secondaryAuth,email,password);await setDoc(doc(db,"users",c.user.uid),{...data,email,active:true,createdAt:serverTimestamp(),createdBy:TEACHER_UID});await signOut(secondaryAuth);await deleteApp(secondary);return c.user.uid}
 catch(err){try{await deleteApp(secondary)}catch{}throw err}
}
$("studentForm").addEventListener("submit",async e=>{e.preventDefault();msg("studentMsg","Öğrenci oluşturuluyor…");
 try{await createAccount({email:$("studentEmail").value.trim(),password:$("studentPassword").value,data:{name:$("studentName").value.trim(),role:"student"},label:"studentCreator"});e.target.reset();msg("studentMsg","Öğrenci hesabı oluşturuldu.","success");await loadUsers()}
 catch(err){msg("studentMsg","Oluşturulamadı: "+err.message,"error")}});
$("parentForm").addEventListener("submit",async e=>{e.preventDefault();const sid=$("parentStudent").value;const s=students.find(x=>x.id===sid);if(!s)return;msg("parentMsg","Veli hesabı oluşturuluyor…");
 try{await createAccount({email:$("parentEmail").value.trim(),password:$("parentPassword").value,data:{name:$("parentName").value.trim(),role:"parent",studentId:sid,studentName:s.name,studentEmail:s.email},label:"parentCreator"});e.target.reset();msg("parentMsg","Veli hesabı oluşturuldu ve öğrenciye bağlandı.","success");await loadUsers()}
 catch(err){msg("parentMsg","Oluşturulamadı: "+err.message,"error")}});
