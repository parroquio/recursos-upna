use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use flate2::read::ZlibDecoder;
use serde::{Deserialize, Serialize};
use std::io::Read;

#[derive(Debug, Clone, Serialize)]
pub struct SystemPrinter {
    pub name: String,
    pub is_default: bool,
    pub status: String,
    pub driver_name: String,
    pub port_name: String,
    pub is_virtual: bool,
    pub needs_output_file: bool,
    pub supports_duplex: bool,
    pub supports_color: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PrintJobStartRequest {
    pub printer_name: String,
    pub document_title: String,
    pub copies: u16,
    pub orientation: String, // "auto" | "portrait" | "landscape"
    pub color_mode: String,  // "color" | "grayscale"
    pub duplex: String,      // "none" | "long" | "short"
    pub paper_size: String,  // "A4" | "Letter" | "A3" | "A5" | "Legal"
    pub scale_mode: String,  // "fit" | "actual"
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PrintPageRequest {
    pub job_id: String,
    pub width: u32,
    pub height: u32,
    pub page_width_pt: f64,
    pub page_height_pt: f64,
    pub is_landscape: bool,
    pub rgba_base64: String,
    pub compressed: bool,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Deserialize)]
pub struct PrintCupsRequest {
    pub printer_name: String,
    pub document_title: String,
    pub copies: u16,
    pub page_ranges: Option<String>,
    pub orientation: String,
    pub color_mode: String,
    pub duplex: String,
    pub paper_size: String,
    pub scale_mode: String,
    pub pdf_base64: String,
}

pub fn get_backend_kind() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "windows_gdi"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "cups"
    }
}

fn decode_rgba_payload(b64: &str, compressed: bool, expected_len: usize) -> Result<Vec<u8>, String> {
    let raw = BASE64
        .decode(b64)
        .map_err(|e| format!("Error decodificando imagen de página: {e}"))?;
    let bytes = if compressed {
        let mut decoder = ZlibDecoder::new(raw.as_slice());
        let mut out = Vec::with_capacity(expected_len);
        decoder
            .read_to_end(&mut out)
            .map_err(|e| format!("Error descomprimiendo imagen de página: {e}"))?;
        out
    } else {
        raw
    };
    if bytes.len() < expected_len {
        return Err(format!(
            "Tamaño de imagen inválido: esperados {} bytes, recibidos {}",
            expected_len,
            bytes.len()
        ));
    }
    Ok(bytes)
}

// ==========================================
// WINDOWS NATIVE IMPLEMENTATION (WinSpool + GDI)
// ==========================================
#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use std::collections::HashMap;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{mpsc, Mutex, OnceLock};
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Graphics::Gdi::{
        CreateDCW, DeleteDC, GetDeviceCaps, ResetDCW, SetStretchBltMode, StretchDIBits,
        BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DEVMODEW, DEVMODE_COLOR, DEVMODE_DUPLEX,
        DIB_RGB_COLORS, DMCOLOR_COLOR, DMCOLOR_MONOCHROME, DMDUP_HORIZONTAL, DMDUP_SIMPLEX,
        DMDUP_VERTICAL, DMORIENT_LANDSCAPE, DMORIENT_PORTRAIT, DM_COLOR, DM_COPIES, DM_DUPLEX,
        DM_IN_BUFFER, DM_ORIENTATION, DM_OUT_BUFFER, DM_PAPERSIZE, HALFTONE, HORZRES, LOGPIXELSX,
        LOGPIXELSY, PHYSICALHEIGHT, PHYSICALOFFSETX, PHYSICALOFFSETY, PHYSICALWIDTH, SRCCOPY,
        VERTRES,
    };
    use windows::Win32::Graphics::Printing::{
        ClosePrinter, DocumentPropertiesW, EnumPrintersW, GetDefaultPrinterW, OpenPrinterW,
        PRINTER_ATTRIBUTE_WORK_OFFLINE, PRINTER_ENUM_CONNECTIONS, PRINTER_ENUM_LOCAL,
        PRINTER_HANDLE, PRINTER_INFO_2W, PRINTER_STATUS_BUSY, PRINTER_STATUS_DOOR_OPEN,
        PRINTER_STATUS_ERROR, PRINTER_STATUS_NO_TONER, PRINTER_STATUS_OFFLINE,
        PRINTER_STATUS_OUT_OF_MEMORY, PRINTER_STATUS_PAPER_JAM, PRINTER_STATUS_PAPER_OUT,
        PRINTER_STATUS_PAUSED, PRINTER_STATUS_PRINTING, PRINTER_STATUS_PROCESSING,
        PRINTER_STATUS_USER_INTERVENTION, PRINTER_STATUS_WARMING_UP,
    };
    use windows::Win32::Storage::Xps::{
        AbortDoc, DeviceCapabilitiesW, EndDoc, EndPage, StartDocW, StartPage, DC_COLORDEVICE,
        DC_DUPLEX, DOCINFOW,
    };

    // Standard Windows DMPAPER_* constants
    const DMPAPER_LETTER: i16 = 1;
    const DMPAPER_LEGAL: i16 = 5;
    const DMPAPER_A3: i16 = 8;
    const DMPAPER_A4: i16 = 9;
    const DMPAPER_A5: i16 = 11;

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    unsafe fn from_pwstr(ptr: PWSTR) -> String {
        if ptr.is_null() {
            return String::new();
        }
        let mut len = 0usize;
        while *ptr.0.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(ptr.0, len);
        String::from_utf16_lossy(slice)
    }

    fn get_default_printer_name() -> Option<String> {
        unsafe {
            let mut size: u32 = 0;
            let _ = GetDefaultPrinterW(None, &mut size);
            if size == 0 {
                return None;
            }
            let mut buf: Vec<u16> = vec![0u16; size as usize];
            if GetDefaultPrinterW(Some(PWSTR(buf.as_mut_ptr())), &mut size).as_bool() {
                let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                let name = String::from_utf16_lossy(&buf[..len]);
                if !name.is_empty() {
                    return Some(name);
                }
            }
            None
        }
    }

    fn map_printer_status(status: u32, attributes: u32) -> String {
        if (attributes & PRINTER_ATTRIBUTE_WORK_OFFLINE) != 0
            || (status & PRINTER_STATUS_OFFLINE) != 0
        {
            return "offline".to_string();
        }
        if (status & PRINTER_STATUS_PAUSED) != 0 {
            return "paused".to_string();
        }
        let error_mask = PRINTER_STATUS_ERROR
            | PRINTER_STATUS_PAPER_JAM
            | PRINTER_STATUS_PAPER_OUT
            | PRINTER_STATUS_DOOR_OPEN
            | PRINTER_STATUS_OUT_OF_MEMORY
            | PRINTER_STATUS_NO_TONER
            | PRINTER_STATUS_USER_INTERVENTION;
        if (status & error_mask) != 0 {
            return "error".to_string();
        }
        let busy_mask = PRINTER_STATUS_PRINTING
            | PRINTER_STATUS_PROCESSING
            | PRINTER_STATUS_BUSY
            | PRINTER_STATUS_WARMING_UP;
        if (status & busy_mask) != 0 {
            return "busy".to_string();
        }
        "ready".to_string()
    }

    pub fn list_system_printers() -> Result<Vec<SystemPrinter>, String> {
        let default_name = get_default_printer_name().unwrap_or_default();
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;

        unsafe {
            let mut needed: u32 = 0;
            let mut returned: u32 = 0;
            let _ = EnumPrintersW(flags, PCWSTR::null(), 2, None, &mut needed, &mut returned);
            if needed == 0 {
                return Ok(Vec::new());
            }

            let mut buf = vec![0u8; needed as usize];
            if EnumPrintersW(
                flags,
                PCWSTR::null(),
                2,
                Some(buf.as_mut_slice()),
                &mut needed,
                &mut returned,
            )
            .is_err()
            {
                return Err("No se pudieron listar las impresoras de Windows".to_string());
            }

            let infos =
                std::slice::from_raw_parts(buf.as_ptr() as *const PRINTER_INFO_2W, returned as usize);
            let mut printers = Vec::with_capacity(infos.len());

            for info in infos {
                let name = from_pwstr(info.pPrinterName);
                if name.trim().is_empty() {
                    continue;
                }
                let driver_name = from_pwstr(info.pDriverName);
                let port_name = from_pwstr(info.pPortName);
                let status = map_printer_status(info.Status, info.Attributes);

                let port_upper = port_name.to_uppercase();
                let driver_upper = driver_name.to_uppercase();
                let name_upper = name.to_uppercase();

                let needs_output_file =
                    port_upper.starts_with("PORTPROMPT:") || port_upper == "FILE:";
                let is_virtual = needs_output_file
                    || driver_upper.contains("PDF")
                    || driver_upper.contains("XPS")
                    || driver_upper.contains("ONENOTE")
                    || driver_upper.contains("FAX")
                    || name_upper.contains("PRINT TO PDF")
                    || name_upper.contains("ONENOTE")
                    || name_upper.contains("XPS")
                    || name_upper.contains("FAX");

                let wide_name = to_wide(&name);
                let wide_port = to_wide(&port_name);

                let duplex_cap = DeviceCapabilitiesW(
                    PCWSTR(wide_name.as_ptr()),
                    PCWSTR(wide_port.as_ptr()),
                    DC_DUPLEX,
                    None,
                    None,
                );
                let supports_duplex = duplex_cap == 1;

                let color_cap = DeviceCapabilitiesW(
                    PCWSTR(wide_name.as_ptr()),
                    PCWSTR(wide_port.as_ptr()),
                    DC_COLORDEVICE,
                    None,
                    None,
                );
                // Some drivers return -1 when DC_COLORDEVICE is not implemented; default true unless explicitly 0
                let supports_color = color_cap != 0;

                let is_default = !default_name.is_empty()
                    && name.eq_ignore_ascii_case(&default_name);

                printers.push(SystemPrinter {
                    name,
                    is_default,
                    status,
                    driver_name,
                    port_name,
                    is_virtual,
                    needs_output_file,
                    supports_duplex,
                    supports_color,
                });
            }

            // Sort: default printer first, then physical printers, then virtual, alphabetically
            printers.sort_by(|a, b| {
                b.is_default
                    .cmp(&a.is_default)
                    .then_with(|| a.is_virtual.cmp(&b.is_virtual))
                    .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            });

            Ok(printers)
        }
    }

    enum WorkerCmd {
        AddPage {
            req: PrintPageRequest,
            reply: mpsc::SyncSender<Result<(), String>>,
        },
        Finish {
            reply: mpsc::SyncSender<Result<(), String>>,
        },
        Cancel {
            reply: mpsc::SyncSender<Result<(), String>>,
        },
    }

    struct JobHandle {
        tx: mpsc::Sender<WorkerCmd>,
    }

    static NEXT_JOB_ID: AtomicU64 = AtomicU64::new(1);
    static ACTIVE_JOBS: OnceLock<Mutex<HashMap<String, JobHandle>>> = OnceLock::new();

    fn jobs_map() -> &'static Mutex<HashMap<String, JobHandle>> {
        ACTIVE_JOBS.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn paper_size_code(paper_size: &str) -> i16 {
        match paper_size.to_uppercase().as_str() {
            "LETTER" => DMPAPER_LETTER,
            "LEGAL" => DMPAPER_LEGAL,
            "A3" => DMPAPER_A3,
            "A5" => DMPAPER_A5,
            _ => DMPAPER_A4,
        }
    }

    unsafe fn set_devmode_orientation(dm: &mut DEVMODEW, landscape: bool) {
        dm.dmFields |= DM_ORIENTATION;
        dm.Anonymous1.Anonymous1.dmOrientation = if landscape {
            DMORIENT_LANDSCAPE as i16
        } else {
            DMORIENT_PORTRAIT as i16
        };
    }

    pub fn start_job(req: PrintJobStartRequest) -> Result<String, String> {
        let job_id = format!("job-{}", NEXT_JOB_ID.fetch_add(1, Ordering::Relaxed));
        let (cmd_tx, cmd_rx) = mpsc::channel::<WorkerCmd>();
        let (init_tx, init_rx) = mpsc::sync_channel::<Result<(), String>>(1);

        let req_clone = req.clone();
        std::thread::spawn(move || {
            unsafe {
                let wide_printer = to_wide(&req_clone.printer_name);
                let mut hprinter = PRINTER_HANDLE::default();
                if OpenPrinterW(PCWSTR(wide_printer.as_ptr()), &mut hprinter, None).is_err() {
                    let _ = init_tx.send(Err(format!(
                        "No se pudo abrir la impresora \"{}\"",
                        req_clone.printer_name
                    )));
                    return;
                }

                let dm_size = DocumentPropertiesW(
                    None,
                    hprinter,
                    PCWSTR(wide_printer.as_ptr()),
                    None,
                    None,
                    0,
                );
                if dm_size <= 0 {
                    let _ = ClosePrinter(hprinter);
                    let _ = init_tx.send(Err(
                        "No se pudieron leer las propiedades de la impresora".to_string()
                    ));
                    return;
                }

                let alloc_len = (dm_size as usize).max(std::mem::size_of::<DEVMODEW>());
                let mut dm_buf = vec![0u8; alloc_len];
                let dm_ptr = dm_buf.as_mut_ptr() as *mut DEVMODEW;

                let get_res = DocumentPropertiesW(
                    None,
                    hprinter,
                    PCWSTR(wide_printer.as_ptr()),
                    Some(dm_ptr),
                    None,
                    DM_OUT_BUFFER.0,
                );
                if get_res < 0 {
                    let _ = ClosePrinter(hprinter);
                    let _ = init_tx.send(Err(
                        "Error inicializando la configuración de la impresora".to_string()
                    ));
                    return;
                }

                {
                    let dm = &mut *dm_ptr;
                    // Paper size
                    dm.dmFields |= DM_PAPERSIZE;
                    dm.Anonymous1.Anonymous1.dmPaperSize = paper_size_code(&req_clone.paper_size);

                    // Copies
                    dm.dmFields |= DM_COPIES;
                    dm.Anonymous1.Anonymous1.dmCopies = req_clone.copies.clamp(1, 99) as i16;

                    // Orientation
                    let initial_landscape = req_clone.orientation == "landscape";
                    set_devmode_orientation(dm, initial_landscape);

                    // Color
                    dm.dmFields |= DM_COLOR;
                    dm.dmColor = if req_clone.color_mode == "grayscale" {
                        DEVMODE_COLOR(DMCOLOR_MONOCHROME.0)
                    } else {
                        DEVMODE_COLOR(DMCOLOR_COLOR.0)
                    };

                    // Duplex
                    dm.dmFields |= DM_DUPLEX;
                    dm.dmDuplex = match req_clone.duplex.as_str() {
                        "long" => DEVMODE_DUPLEX(DMDUP_VERTICAL.0),
                        "short" => DEVMODE_DUPLEX(DMDUP_HORIZONTAL.0),
                        _ => DEVMODE_DUPLEX(DMDUP_SIMPLEX.0),
                    };
                }

                // Validate/merge DEVMODE with driver
                let _ = DocumentPropertiesW(
                    None,
                    hprinter,
                    PCWSTR(wide_printer.as_ptr()),
                    Some(dm_ptr),
                    Some(dm_ptr),
                    (DM_IN_BUFFER | DM_OUT_BUFFER).0,
                );
                let _ = ClosePrinter(hprinter);

                let hdc = CreateDCW(
                    PCWSTR::null(),
                    PCWSTR(wide_printer.as_ptr()),
                    PCWSTR::null(),
                    Some(dm_ptr),
                );
                if hdc.is_invalid() {
                    let _ = init_tx.send(Err(format!(
                        "No se pudo crear el contexto de impresión para \"{}\"",
                        req_clone.printer_name
                    )));
                    return;
                }

                let wide_doc_title = to_wide(&req_clone.document_title);
                let wide_output = req_clone
                    .output_path
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .map(to_wide);

                let doc_info = DOCINFOW {
                    cbSize: std::mem::size_of::<DOCINFOW>() as i32,
                    lpszDocName: PCWSTR(wide_doc_title.as_ptr()),
                    lpszOutput: wide_output
                        .as_ref()
                        .map(|v| PCWSTR(v.as_ptr()))
                        .unwrap_or(PCWSTR::null()),
                    lpszDatatype: PCWSTR::null(),
                    fwType: 0,
                };

                let doc_id = StartDocW(hdc, &doc_info);
                if doc_id <= 0 {
                    let _ = DeleteDC(hdc);
                    let _ = init_tx.send(Err(
                        "Trabajo de impresión cancelado o rechazado por la impresora".to_string()
                    ));
                    return;
                }

                let _ = init_tx.send(Ok(()));

                let mut current_landscape = req_clone.orientation == "landscape";
                let grayscale = req_clone.color_mode == "grayscale";
                let auto_orient = req_clone.orientation == "auto";
                let actual_scale = req_clone.scale_mode == "actual";
                let mut doc_ended = false;

                while let Ok(cmd) = cmd_rx.recv() {
                    match cmd {
                        WorkerCmd::AddPage { req: page, reply } => {
                            let res = (|| -> Result<(), String> {
                                let w = page.width;
                                let h = page.height;
                                if w == 0 || h == 0 {
                                    return Err("Dimensiones de página inválidas".to_string());
                                }
                                let expected = (w as usize)
                                    .checked_mul(h as usize)
                                    .and_then(|v| v.checked_mul(4))
                                    .ok_or_else(|| "Tamaño de página desbordado".to_string())?;
                                let mut pixels =
                                    decode_rgba_payload(&page.rgba_base64, page.compressed, expected)?;

                                // Convert RGBA -> BGRA (and optional true grayscale)
                                for chunk in pixels[..expected].chunks_exact_mut(4) {
                                    let r = chunk[0];
                                    let g = chunk[1];
                                    let b = chunk[2];
                                    if grayscale {
                                        let y = ((77u32 * r as u32
                                            + 150u32 * g as u32
                                            + 29u32 * b as u32)
                                            >> 8) as u8;
                                        chunk[0] = y;
                                        chunk[1] = y;
                                        chunk[2] = y;
                                        chunk[3] = 0;
                                    } else {
                                        chunk[0] = b;
                                        chunk[1] = g;
                                        chunk[2] = r;
                                        chunk[3] = 0;
                                    }
                                }

                                if auto_orient && page.is_landscape != current_landscape {
                                    current_landscape = page.is_landscape;
                                    set_devmode_orientation(&mut *dm_ptr, current_landscape);
                                    let _ = ResetDCW(hdc, dm_ptr);
                                }

                                if StartPage(hdc) <= 0 {
                                    return Err("Error iniciando página en la impresora".to_string());
                                }

                                let horz_res = GetDeviceCaps(Some(hdc), HORZRES).max(1);
                                let vert_res = GetDeviceCaps(Some(hdc), VERTRES).max(1);
                                let dpi_x = GetDeviceCaps(Some(hdc), LOGPIXELSX).max(72) as f64;
                                let dpi_y = GetDeviceCaps(Some(hdc), LOGPIXELSY).max(72) as f64;
                                let phys_w = GetDeviceCaps(Some(hdc), PHYSICALWIDTH).max(horz_res);
                                let phys_h = GetDeviceCaps(Some(hdc), PHYSICALHEIGHT).max(vert_res);
                                let off_x = GetDeviceCaps(Some(hdc), PHYSICALOFFSETX).max(0);
                                let off_y = GetDeviceCaps(Some(hdc), PHYSICALOFFSETY).max(0);

                                let (dst_x, dst_y, dst_w, dst_h) = if actual_scale
                                    && page.page_width_pt > 0.0
                                    && page.page_height_pt > 0.0
                                {
                                    let tw = ((page.page_width_pt / 72.0) * dpi_x).round() as i32;
                                    let th = ((page.page_height_pt / 72.0) * dpi_y).round() as i32;
                                    let dx = ((phys_w - tw) / 2) - off_x;
                                    let dy = ((phys_h - th) / 2) - off_y;
                                    (dx, dy, tw.max(1), th.max(1))
                                } else {
                                    let scale = (horz_res as f64 / w as f64)
                                        .min(vert_res as f64 / h as f64);
                                    let dw = ((w as f64 * scale).round() as i32).max(1);
                                    let dh = ((h as f64 * scale).round() as i32).max(1);
                                    let dx = (horz_res - dw) / 2;
                                    let dy = (vert_res - dh) / 2;
                                    (dx, dy, dw, dh)
                                };

                                let bmi = BITMAPINFO {
                                    bmiHeader: BITMAPINFOHEADER {
                                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                                        biWidth: w as i32,
                                        biHeight: -(h as i32), // top-down DIB
                                        biPlanes: 1,
                                        biBitCount: 32,
                                        biCompression: BI_RGB.0,
                                        biSizeImage: 0,
                                        biXPelsPerMeter: 0,
                                        biYPelsPerMeter: 0,
                                        biClrUsed: 0,
                                        biClrImportant: 0,
                                    },
                                    bmiColors: [Default::default()],
                                };

                                let _ = SetStretchBltMode(hdc, HALFTONE);
                                let drawn = StretchDIBits(
                                    hdc,
                                    dst_x,
                                    dst_y,
                                    dst_w,
                                    dst_h,
                                    0,
                                    0,
                                    w as i32,
                                    h as i32,
                                    Some(pixels.as_ptr() as *const std::ffi::c_void),
                                    &bmi,
                                    DIB_RGB_COLORS,
                                    SRCCOPY,
                                );

                                let end_res = EndPage(hdc);
                                if drawn == 0 || end_res <= 0 {
                                    return Err("Error enviando página a la impresora".to_string());
                                }
                                Ok(())
                            })();
                            let _ = reply.send(res);
                        }
                        WorkerCmd::Finish { reply } => {
                            let res = if EndDoc(hdc) > 0 {
                                Ok(())
                            } else {
                                Err("Error finalizando el trabajo de impresión".to_string())
                            };
                            doc_ended = true;
                            let _ = DeleteDC(hdc);
                            let _ = reply.send(res);
                            break;
                        }
                        WorkerCmd::Cancel { reply } => {
                            let _ = AbortDoc(hdc);
                            doc_ended = true;
                            let _ = DeleteDC(hdc);
                            let _ = reply.send(Ok(()));
                            break;
                        }
                    }
                }

                if !doc_ended {
                    let _ = AbortDoc(hdc);
                    let _ = DeleteDC(hdc);
                }
            }
        });

        match init_rx.recv() {
            Ok(Ok(())) => {
                jobs_map()
                    .lock()
                    .unwrap()
                    .insert(job_id.clone(), JobHandle { tx: cmd_tx });
                Ok(job_id)
            }
            Ok(Err(e)) => Err(e),
            Err(_) => Err("El hilo de impresión terminó inesperadamente".to_string()),
        }
    }

    pub fn add_page(req: PrintPageRequest) -> Result<(), String> {
        let tx = {
            let map = jobs_map().lock().unwrap();
            map.get(&req.job_id)
                .map(|h| h.tx.clone())
                .ok_or_else(|| "Trabajo de impresión no encontrado".to_string())?
        };
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        tx.send(WorkerCmd::AddPage {
            req,
            reply: reply_tx,
        })
        .map_err(|_| "El trabajo de impresión ya se cerró".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "Error esperando respuesta de la impresora".to_string())?
    }

    pub fn finish_job(job_id: &str) -> Result<(), String> {
        let handle = {
            let mut map = jobs_map().lock().unwrap();
            map.remove(job_id)
                .ok_or_else(|| "Trabajo de impresión no encontrado".to_string())?
        };
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        handle
            .tx
            .send(WorkerCmd::Finish { reply: reply_tx })
            .map_err(|_| "El trabajo de impresión ya se cerró".to_string())?;
        reply_rx
            .recv()
            .map_err(|_| "Error finalizando el trabajo de impresión".to_string())?
    }

    pub fn cancel_job(job_id: &str) -> Result<(), String> {
        let handle = {
            let mut map = jobs_map().lock().unwrap();
            map.remove(job_id)
        };
        if let Some(handle) = handle {
            let (reply_tx, reply_rx) = mpsc::sync_channel(1);
            let _ = handle.tx.send(WorkerCmd::Cancel { reply: reply_tx });
            let _ = reply_rx.recv();
        }
        Ok(())
    }

    pub fn print_cups(_req: PrintCupsRequest) -> Result<(), String> {
        Err("CUPS no se utiliza en Windows".to_string())
    }
}

// ==========================================
// UNIX (macOS / Linux) IMPLEMENTATION (CUPS lpstat + lp)
// ==========================================
#[cfg(not(target_os = "windows"))]
mod platform {
    use super::*;
    use std::process::Command;

    pub fn list_system_printers() -> Result<Vec<SystemPrinter>, String> {
        let default_name = Command::new("lpstat")
            .arg("-d")
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|s| {
                s.lines()
                    .find_map(|line| line.split(':').nth(1).map(|v| v.trim().to_string()))
            })
            .unwrap_or_default();

        let output = Command::new("lpstat")
            .arg("-p")
            .output()
            .map_err(|e| format!("No se pudo ejecutar lpstat: {e}"))?;

        let stdout = String::from_utf8_lossy(&output.stdout);
        let mut printers = Vec::new();
        for line in stdout.lines() {
            let trimmed = line.trim();
            // English: "printer MyPrinter is idle..." / Spanish: "la impresora MyPrinter está inactiva..."
            let rest = if let Some(r) = trimmed.strip_prefix("printer ") {
                r
            } else if let Some(r) = trimmed.strip_prefix("la impresora ") {
                r
            } else {
                continue;
            };
            let name = match rest.split_whitespace().next() {
                Some(n) if !n.is_empty() => n.to_string(),
                _ => continue,
            };
            let lower = rest.to_lowercase();
            let status = if lower.contains("disabled") || lower.contains("deshabilit") {
                "paused"
            } else if lower.contains("printing") || lower.contains("imprimiendo") {
                "busy"
            } else {
                "ready"
            };
            let is_default = !default_name.is_empty() && name == default_name;
            printers.push(SystemPrinter {
                name,
                is_default,
                status: status.to_string(),
                driver_name: "CUPS".to_string(),
                port_name: String::new(),
                is_virtual: false,
                needs_output_file: false,
                supports_duplex: true,
                supports_color: true,
            });
        }

        printers.sort_by(|a, b| {
            b.is_default
                .cmp(&a.is_default)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(printers)
    }

    pub fn start_job(_req: PrintJobStartRequest) -> Result<String, String> {
        Err("Usa print_pdf_cups en macOS/Linux".to_string())
    }

    pub fn add_page(_req: PrintPageRequest) -> Result<(), String> {
        Err("Usa print_pdf_cups en macOS/Linux".to_string())
    }

    pub fn finish_job(_job_id: &str) -> Result<(), String> {
        Ok(())
    }

    pub fn cancel_job(_job_id: &str) -> Result<(), String> {
        Ok(())
    }

    pub fn print_cups(req: PrintCupsRequest) -> Result<(), String> {
        let bytes = BASE64
            .decode(&req.pdf_base64)
            .map_err(|e| format!("Error decodificando PDF: {e}"))?;
        let tmp_path = std::env::temp_dir().join(format!(
            "recursos_upna_print_{}_{}.pdf",
            std::process::id(),
            chrono::Utc::now().timestamp_millis()
        ));
        std::fs::write(&tmp_path, &bytes)
            .map_err(|e| format!("Error escribiendo PDF temporal: {e}"))?;

        let mut cmd = Command::new("lp");
        cmd.arg("-d").arg(&req.printer_name);
        cmd.arg("-t").arg(&req.document_title);
        cmd.arg("-n").arg(req.copies.clamp(1, 99).to_string());

        if let Some(ranges) = req.page_ranges.as_deref().filter(|s| !s.trim().is_empty()) {
            cmd.arg("-P").arg(ranges.trim());
        }

        let media = match req.paper_size.to_uppercase().as_str() {
            "LETTER" => "na_letter_8.5x11in",
            "LEGAL" => "na_legal_8.5x14in",
            "A3" => "iso_a3_297x420mm",
            "A5" => "iso_a5_148x210mm",
            _ => "iso_a4_210x297mm",
        };
        cmd.arg("-o").arg(format!("media={media}"));

        match req.duplex.as_str() {
            "long" => {
                cmd.arg("-o").arg("sides=two-sided-long-edge");
            }
            "short" => {
                cmd.arg("-o").arg("sides=two-sided-short-edge");
            }
            _ => {
                cmd.arg("-o").arg("sides=one-sided");
            }
        }

        if req.color_mode == "grayscale" {
            cmd.arg("-o").arg("ColorModel=Gray");
        }
        if req.scale_mode == "fit" {
            cmd.arg("-o").arg("fit-to-page");
        }
        match req.orientation.as_str() {
            "portrait" => {
                cmd.arg("-o").arg("orientation-requested=3");
            }
            "landscape" => {
                cmd.arg("-o").arg("orientation-requested=4");
            }
            _ => {}
        }

        cmd.arg(&tmp_path);

        let output = cmd.output();
        let _ = std::fs::remove_file(&tmp_path);

        match output {
            Ok(out) if out.status.success() => Ok(()),
            Ok(out) => Err(format!(
                "Error al imprimir: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            )),
            Err(e) => Err(format!("No se pudo ejecutar lp: {e}")),
        }
    }
}

pub fn list_system_printers() -> Result<Vec<SystemPrinter>, String> {
    platform::list_system_printers()
}

pub fn start_job(req: PrintJobStartRequest) -> Result<String, String> {
    platform::start_job(req)
}

pub fn add_page(req: PrintPageRequest) -> Result<(), String> {
    platform::add_page(req)
}

pub fn finish_job(job_id: &str) -> Result<(), String> {
    platform::finish_job(job_id)
}

pub fn cancel_job(job_id: &str) -> Result<(), String> {
    platform::cancel_job(job_id)
}

pub fn print_cups(req: PrintCupsRequest) -> Result<(), String> {
    platform::print_cups(req)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_list_system_printers_runs() {
        let printers = list_system_printers().expect("list_system_printers should succeed");
        for p in &printers {
            assert!(!p.name.is_empty());
        }
    }
}
