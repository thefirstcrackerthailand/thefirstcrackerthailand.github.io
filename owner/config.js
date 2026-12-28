// ตั้งค่าเว็บแอปเจ้าของร้าน (Cafe POS Owner)
// clientId: OAuth Client ID แบบ "Web application" ที่สร้างใน Google Cloud project
//           เดียวกับแอป POS บนเครื่อง Sunmi — ต้องอยู่ project เดียวกัน
//           ไม่อย่างนั้นสิทธิ์ drive.file จะมองไม่เห็นชีตที่แอปสร้างไว้
//           และต้องเพิ่ม https://thefirstcrackerthailand.github.io ใน "Authorized JavaScript origins"
// apiKey, appId: ไม่บังคับ ใส่ไว้เพื่อเปิดปุ่ม "เลือกไฟล์จาก Drive" (Google Picker)
//           appId = Project number ของ Google Cloud project
window.OWNER_CONFIG = {
  clientId: '468257323147-rgk1rfls3tbfp0ie8clceus1rcfvfd2v.apps.googleusercontent.com',
  apiKey: '',
  appId: '',
  // ระบบลงเวลาพนักงาน (Cloud Function "att") — เว้นว่างเพื่อซ่อนแท็บพนักงาน
  attApi: 'https://asia-southeast1-mythpos-23e51.cloudfunctions.net/att'
};
