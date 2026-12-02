// Cấu hình kết nối Supabase. Để trống = chế độ thử nghiệm (dữ liệu chỉ nằm trong máy).
// URL và khóa "anon" là loại khóa công khai theo thiết kế của Supabase; dữ liệu được bảo vệ bằng đăng nhập và phân quyền theo dòng (RLS).
// TUYỆT ĐỐI không dán khóa "service_role" vào đây.
window.ROSES_CONFIG = { supabaseUrl: '', supabaseAnonKey: '' };
