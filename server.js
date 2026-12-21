const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = 3000;
const DB_FILE = path.join(__dirname, 'attendance_db.json');

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.static(__dirname));

function readDBFromDisk() {
  if (!fs.existsSync(DB_FILE)) {
    const initial = { employees: [], attendance: [], deletedIds: [] };
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return {
      employees: Array.isArray(parsed.employees) ? parsed.employees : [],
      attendance: Array.isArray(parsed.attendance) ? parsed.attendance : [],
      deletedIds: Array.isArray(parsed.deletedIds) ? parsed.deletedIds : []
    };
  } catch (err) {
    console.error('Error reading DB file, starting fresh in memory:', err);
    return { employees: [], attendance: [], deletedIds: [] };
  }
}

let memDB = readDBFromDisk();
let writeTimer = null;

function persistDBAsync() {
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    const snapshot = JSON.stringify(memDB, null, 2);
    fs.writeFile(DB_FILE, snapshot, (err) => {
      if (err) console.error('Async DB write error:', err);
    });
  }, 150);
}

app.get('/api/db', (req, res) => {
  try {
    const deletedSet = new Set(memDB.deletedIds || []);
    const cleanEmployees = (memDB.employees || []).filter(e => e && !deletedSet.has(e.id));
    const cleanAttendance = (memDB.attendance || []).filter(a => a && !deletedSet.has(a.empId));

    res.json({
      success: true,
      employees: cleanEmployees,
      attendance: cleanAttendance,
      deletedIds: Array.from(deletedSet)
    });
  } catch (err) {
    console.error('Read DB error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Push & force-delete endpoint: App -> Server (chunk-safe merge)
app.post('/api/full-sync', (req, res) => {
  try {
    const clientData = req.body || {};
    const hasEmployees = Array.isArray(clientData.employees);
    const hasAttendance = Array.isArray(clientData.attendance);
    const deletedIds = Array.isArray(clientData.deletedIds) ? clientData.deletedIds : [];
    const forceEmpty = clientData.forceEmpty === true;

    const deletedSet = new Set([...(memDB.deletedIds || []), ...deletedIds]);

    // Guard against accidental empty pushes overwriting non-empty server data
    const serverHasData =
      (memDB.employees && memDB.employees.length > 0) ||
      (memDB.attendance && memDB.attendance.length > 0);
    const incomingIsEmpty =
      (!hasEmployees || clientData.employees.length === 0) &&
      (!hasAttendance || clientData.attendance.length === 0);

    if (serverHasData && incomingIsEmpty && deletedIds.length === 0 && !forceEmpty) {
      console.warn('[SYNC] Blocked accidental empty push to protect existing server data');
      return res.status(409).json({
        success: false,
        error: 'Blocked empty sync payload while server has existing records'
      });
    }

    if (hasEmployees) {
      const byId = new Map(
        (memDB.employees || [])
          .filter(e => e && !deletedSet.has(e.id))
          .map(e => [e.id, e])
      );
      for (const emp of clientData.employees) {
        if (!emp || emp.id === undefined) continue;
        deletedSet.delete(emp.id);
        byId.set(emp.id, emp);
      }
      memDB.employees = Array.from(byId.values());
    } else if (deletedIds.length > 0) {
      memDB.employees = (memDB.employees || []).filter(e => e && !deletedSet.has(e.id));
    }

    memDB.deletedIds = Array.from(deletedSet);

    if (hasAttendance) {
      const attById = new Map(
        (memDB.attendance || [])
          .filter(a => a && !deletedSet.has(a.empId))
          .map(a => [a.id, a])
      );
      for (const rec of clientData.attendance) {
        if (!rec || !rec.id || deletedSet.has(rec.empId)) continue;
        attById.set(rec.id, rec);
      }
      memDB.attendance = Array.from(attById.values());
    } else if (deletedIds.length > 0) {
      memDB.attendance = (memDB.attendance || []).filter(a => a && !deletedSet.has(a.empId));
    }

    persistDBAsync();

    console.log(
      `[SYNC] emp=${memDB.employees.length} rec=${memDB.attendance.length} del=${memDB.deletedIds.length}`
    );

    res.json({
      success: true,
      pushed: true,
      employeesCount: memDB.employees.length,
      attendanceCount: memDB.attendance.length,
      deletedIds: memDB.deletedIds
    });
  } catch (err) {
    console.error('Push error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`✅ Face Attendance Server running at http://localhost:${PORT}`);
  console.log(`📊 Dashboard available at http://localhost:${PORT}/dashboard.html`);
});
