// ตั้งค่าหน้าสั่งเมนูออนไลน์
// คัดลอกค่าจาก Firebase console → Project settings → Your apps → Web app (SDK setup and configuration → Config)
// ค่าเหล่านี้ไม่ใช่ความลับ ใส่ในเว็บได้ (ความปลอดภัยอยู่ที่ Firestore rules)
// ปล่อย apiKey ว่างไว้ = โหมดทดลอง (เมนูตัวอย่าง ไม่ส่งออเดอร์จริง)
window.ORDER_CONFIG = {
  firebase: {
    apiKey: "AIzaSyAZxssjKahAuEfTww01fO3EVhR5f2m_bAk",
    authDomain: "mythpos-23e51.firebaseapp.com",
    projectId: "mythpos-23e51",
    appId: "1:1058685500305:web:22cf34b9594caf2d14b830",
  },
  // ข้อความเพิ่มเติมใต้ชื่อร้าน (ไม่บังคับ)
  tagline: "สั่งล่วงหน้า แล้วมารับที่ร้าน",
};
