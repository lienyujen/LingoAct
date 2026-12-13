const { execFile } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { promisify } = require('node:util')

const runFile = promisify(execFile)

const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing.dll -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class LingoActGdiCapture {
  [DllImport("user32.dll")]
  private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

  public static void Save(int x, int y, int width, int height, string file) {
    IntPtr previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
    if (previous == IntPtr.Zero) previous = SetThreadDpiAwarenessContext(new IntPtr(-3));
    if (previous == IntPtr.Zero) throw new InvalidOperationException("Could not select a per-monitor DPI context.");
    try {
      using (var image = new Bitmap(width, height, PixelFormat.Format24bppRgb))
      using (var graphics = Graphics.FromImage(image)) {
        graphics.CopyFromScreen(x, y, 0, 0, image.Size);
        image.Save(file, ImageFormat.Png);
      }
    } finally {
      SetThreadDpiAwarenessContext(previous);
    }
  }
}
'@
[LingoActGdiCapture]::Save(
  [int]$env:LINGOACT_CAPTURE_X, [int]$env:LINGOACT_CAPTURE_Y,
  [int]$env:LINGOACT_CAPTURE_WIDTH, [int]$env:LINGOACT_CAPTURE_HEIGHT,
  $env:LINGOACT_CAPTURE_FILE)
`

async function captureWithGdi(screen, displayId, run = runFile) {
  const display = screen.getAllDisplays().find(item => item.id === displayId)
  if (!display) throw new Error('The selected display is no longer available.')
  // The selector still uses Electron's DIP bounds. GDI needs physical pixels,
  // including negative coordinates on monitors to the left or above the primary.
  const { x, y, width, height } = screen.dipToScreenRect(null, display.bounds)
  if (![x, y, width, height].every(Number.isInteger) || width < 1 || height < 1) {
    throw new Error('Windows returned invalid screen bounds.')
  }

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'lingoact-gdi-'))
  try {
    const file = path.join(directory, 'screen.png')
    const executable = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    // The command is fixed. Coordinates and the temporary path travel as data
    // so a path with quotes or non-ASCII characters cannot change the script.
    await run(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      windowsHide: true,
      timeout: 10_000,
      env: {
        ...process.env,
        LINGOACT_CAPTURE_X: String(x),
        LINGOACT_CAPTURE_Y: String(y),
        LINGOACT_CAPTURE_WIDTH: String(width),
        LINGOACT_CAPTURE_HEIGHT: String(height),
        LINGOACT_CAPTURE_FILE: file,
      },
    })
    const png = await fs.readFile(file)
    const signature = Buffer.from('89504e470d0a1a0a', 'hex')
    if (png.length < 24 || !png.subarray(0, 8).equals(signature)
      || png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) {
      throw new Error('Windows GDI did not return an image of the selected display.')
    }
    return {
      id: `gdi:${displayId}`,
      displayId: String(displayId),
      displayBounds: display.bounds,
      name: display.label,
      width,
      height,
      thumbnailDataUrl: `data:image/png;base64,${png.toString('base64')}`,
      appIconDataUrl: null,
    }
  } catch (error) {
    if (error.killed) throw new Error('Windows GDI capture timed out.')
    // execFile includes the entire invocation in its message. Classroom logs
    // only need the outcome and the first line of the Windows error.
    if (error.stderr) throw new Error(`Windows GDI capture failed: ${error.stderr.trim().split(/\r?\n/, 1)[0]}`)
    throw error
  } finally {
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 2 }).catch(() => {})
  }
}

function createWindowsCapture(captureNative, captureGdi, diagnostic) {
  const useGdi = new Set()
  return async (displayId) => {
    if (displayId === undefined) return captureNative(displayId)
    if (!useGdi.has(displayId)) {
      try {
        return await captureNative(displayId)
      } catch (error) {
        diagnostic({ event: 'screen-capture-fallback', reason: error.message })
      }
    }
    const capture = await captureGdi(displayId)
    if (!useGdi.has(displayId)) diagnostic({ event: 'screen-capture-fallback-succeeded', backend: 'windows-gdi' })
    // Reusing the working backend avoids crashing a fresh Electron process at
    // every screenshot on this monitor for the rest of the class.
    useGdi.add(displayId)
    return capture
  }
}

module.exports = { captureWithGdi, createWindowsCapture }
