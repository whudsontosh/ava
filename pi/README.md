# Ava Vault: Pi storage for Ava

Turns a Raspberry Pi (4 or 5, with a USB drive or SSD) into file storage that Ava can search, read, organize and save
to, and that your phone can reach through Ava.

## Set up

1. Plug the drive into the Pi. Any drive with files works: ext4 is best, exFAT and NTFS (formatted on a PC) are fine.
   The installer never formats anything, and files already on the drive stay (Ava will see them).
2. On the Pi (Raspberry Pi OS), open a terminal and run:

   ```
   curl -fsSL https://raw.githubusercontent.com/whudsontosh/ava/main/pi/install.sh | sudo bash
   ```

   Pick the drive when asked. At the end it shows an **address** and a **code**.
3. In Ava on your PC: **Settings → Storage**, enter both, press **Pair**.

Give the Pi a fixed address in your router (a "DHCP reservation") so Ava always finds it. If the address changes
anyway, Ava tries the Pi's name (`raspberrypi.local`) by itself.

### On a campus or shared network

University and shared Wi-Fi usually stops devices from reaching each other, so `ssh pi@raspberrypi.local` fails and
Ava couldn't reach the Pi either. Two steps get around it:

1. **To get in the first time**, connect the Pi straight to your PC with an Ethernet cable (the Pi keeps its Wi-Fi
   for internet) and run `ssh yourname@raspberrypi.local` on the PC.
2. **Install Tailscale on the Pi** (your PC already has it if you use the Funnel phone option), signed in to the same
   account:

   ```
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```

   Open the link it prints, sign in, then run the installer above. It shows the Pi's Tailscale address
   (`100.x.y.z`); pair with that, and unplug the cable. If Tailscale was added after Ava Vault, run
   `sudo ava-vault pair` for a new code with the Tailscale address.

## On the Pi

| Command | What it does |
| --- | --- |
| `sudo ava-vault pair` | A new pairing code (works once, for 30 minutes) |
| `sudo ava-vault status` | Storage folder, free space, address, paired PCs |
| `sudo ava-vault unpair NAME` | Remove a paired PC or tablet |
| `sudo ava-vault public on` | Give the Pi a public address (Tailscale Funnel) so your tablet's notes reach it without your PC |
| `sudo ava-vault public off` | Close that address again |
| `sudo systemctl restart ava-vault` | Restart the service |
| `journalctl -u ava-vault` | Its log |

Run the installer again to update; it keeps your storage and paired PCs.

## What Ava can do

- **Find**: by file or folder name, or inside text files, PDFs and Word documents ("find my RRSP receipt").
- **Read**: text, Markdown, code, CSV, PDF (with `poppler-utils`, which the installer adds), Word (.docx), and images
  (Ava sees the picture).
- **Save**: notes and summaries as files; copy files from your PC to the Pi and back (to *Ava Share\From Pi*).
- **Organize**: make folders, move and rename in batches. Ava shows the plan and asks once.
- **Trash**: moves things to `.ava-trash` (asks every time). They can be restored for 30 days, then the Pi empties
  them.

Your phone's **Files** tab has an **On my Pi** section: browse, search, download, and upload into any folder.

## Notes from your tablet

Handwritten notes from the phone app's **Notes** tab are saved in `Notes/<folder>/<title> [id].avanote`, with a
`.md` copy beside each one (title, tags, Ava's typed version and quiz) so Ava's search finds what you wrote.

By default the tablet reaches the Pi through Ava on your PC. To make it work with your PC off:

1. On the Pi, run `sudo ava-vault public on` (Tailscale must be set up; see above). It prints the public address.
2. In the tablet's Notes tab, tap **CONNECT STRAIGHT TO MY PI** while Ava on your PC is running. The tablet gets its
   own key, and from then on saves straight to the Pi.

The tablet keeps every note on itself too, so you can write offline; it syncs when it can reach the Pi. If the same
note was changed in two places, you get both copies. Asking Ava to check a page still needs your PC on.

## How it's built

`ava_vault.py` is a single Python file (standard library only) run by systemd as its own `ava-vault` user, allowed to
write only the storage folder and its settings (`/var/lib/ava-vault`). It serves HTTPS on port 47200 with a
self-made certificate; the pairing code ends with the start of that certificate's fingerprint, so Ava can tell it's
really your Pi, and Ava trusts only that certificate afterwards. Each paired PC gets its own key, and only a hash of
it is stored. Ten wrong keys or codes from one address lock it out for 15 minutes.

Uninstall: `sudo systemctl disable --now ava-vault`, then remove `/opt/ava-vault`, `/var/lib/ava-vault`,
`/etc/systemd/system/ava-vault.service`, `/usr/local/bin/ava-vault` and the `/mnt/ava-vault` line in `/etc/fstab`.
Your files stay on the drive.
