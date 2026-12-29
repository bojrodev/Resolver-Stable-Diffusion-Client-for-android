"""Local controls. Never expose pairing codes through Forge's web interface."""
import tkinter as tk
from tkinter import ttk
import rb_security as security

app = tk.Tk()
app.title("Resolver Bridge")
panel = ttk.Frame(app, padding=20)
panel.pack()
n = len(security.devices())
status = tk.StringVar(value=(f"{n} phone{'' if n == 1 else 's'} paired" if n else "Ready to pair"))


def pair():
    status.set("Enter " + security.issue() + " in Resolver within 5 minutes")


def revoke():
    security.revoke()
    status.set("All phones disconnected")


ttk.Label(panel, textvariable=status, width=54).pack(pady=8)
ttk.Button(panel, text="Pair a phone", command=pair).pack(fill="x")
ttk.Button(panel, text="Disconnect all phones", command=revoke).pack(fill="x", pady=6)
options = {}
for key, label in (("system", "Allow updates, extension management and restart"),
                   ("public", "Also allow system actions on share / ngrok links"),
                   ("permanent", "Allow permanent model and extension deletion")):
    options[key] = tk.BooleanVar(value=security.read("permissions").get(key, False))
    ttk.Checkbutton(panel, text=label, variable=options[key]).pack(anchor="w")


def save():
    security.write("permissions", {k: v.get() for k, v in options.items()})
    status.set("Permissions saved")


ttk.Button(panel, text="Save permissions", command=save).pack(fill="x", pady=8)
app.mainloop()
