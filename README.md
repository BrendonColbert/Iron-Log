# Iron Log

A workout, calorie and macro tracker that runs on your own Raspberry Pi.

## Set up the Pi

You need Raspberry Pi OS (Bullseye or newer). Nothing else has to be installed.

1. **Install Iron Log.** It asks you to choose a password.

   ```sh
   git clone https://github.com/BrendonColbert/Iron-Log.git
   cd Iron-Log
   ./install.sh
   ```

2. **Install Tailscale**, a private network between your own devices. It lets your
   phone reach the Pi from anywhere without opening your home network to the
   internet, and provides the HTTPS that phones require for camera access.

   ```sh
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   sudo tailscale serve --bg 8080
   ```

   The last command prints your address, like `https://raspberrypi.your-tailnet.ts.net`.
   If it asks you to enable HTTPS or Serve, open the link it shows and run it again.

3. **On your phone**, install the Tailscale app and sign in with the same account.
   Open the address in Safari, then tap Share > Add to Home Screen.

4. **Bring over existing data:** in Iron Log, open Settings (top right) >
   Import from GitHub, and enter your old token and passphrase.

## Look after it

| Task | Command, from the `Iron-Log` folder |
| --- | --- |
| Update | `git pull && sudo systemctl restart iron-log` |
| Change password | `python3 server.py --data /var/lib/iron-log set-password && sudo systemctl restart iron-log` |
| See errors | `journalctl -u iron-log` |

Data is in `/var/lib/iron-log/data.json`. The `backups` folder beside it keeps the
state from before the first change of each of the last 30 days you used it. Those
backups are on the same SD card, so copy the folder elsewhere now and then.

To restore a backup:

```sh
sudo systemctl stop iron-log
cp /var/lib/iron-log/backups/2026-01-31.json /var/lib/iron-log/data.json
sudo systemctl start iron-log
```

Close Iron Log on your devices before restoring, and reopen it afterwards.

## Develop

```sh
python3 server.py --data data set-password
python3 server.py --data data        # http://127.0.0.1:8080
python3 -m unittest discover tests
```

`server.py` is the whole server. The app is plain HTML, CSS and JavaScript in
`public/`, with no build step. Barcodes are read on the device by
[zxing-wasm](https://github.com/Sec-ant/zxing-wasm) and looked up in
[Open Food Facts](https://world.openfoodfacts.org).
