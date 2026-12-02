# Format der Testdatei (JSON)

Eine Prüfung ist eine JSON-Datei. Beispiel: `beispiel-ka.json`.

## Kopf

| Feld | Pflicht | Bedeutung |
|---|---|---|
| `title` | ja | Titel der Arbeit |
| `class_label` | nein | Klasse, z. B. `BF1F` |
| `duration_minutes` | nein | Bearbeitungszeit, Standard 45 |
| `settings` | nein | `leave_mode`: `warn` (Standard) oder `strict` · `devices`: `all` (Standard) oder `mobile` (nur Handy/Tablet) · `admit`: `on` (Standard, Startfreigabe mit Kennwort am Platz) oder `off` · `apostrophe_half`: `on` (Standard) oder `off` · `writing_mode`: `digital` oder `paper` · `aids`: erlaubte Hilfsmittel (Text) · `keyboard_gaps`: eigene Tastatur bei Lücken (Standard `true`) · `keyboard_writing`: eigene Tastatur beim Writing (Standard `false`) |
| `parts` | ja | Liste der Teile |

## Teil (`parts[]`)

| Feld | Bedeutung |
|---|---|
| `id`, `title`, `instructions` | Kennung, Überschrift, Arbeitsanweisung |
| `text` | optional: Lesetext, Zeilen mit `\n` getrennt |
| `line_numbers` | optional `true`: Zeilennummern (jede 5. Zeile) |
| `items` | Aufgaben |

## Aufgaben (`items[]`)

Jede Aufgabe braucht eine eindeutige `id` und `points` (Standard 1).

**Lückentext** – `"type": "gap"`
- `prompt`: Satz, die Lücke als `___` (mind. drei Unterstriche)
- `solutions`: Liste aller richtigen Antworten
- `case_sensitive`: optional `true`, sonst egal ob groß/klein
- Automatisch toleriert: Leerzeichen, Satzzeichen am Ende, verschiedene Apostrophe (’ ')

**Multiple Choice** – `"type": "mc"`
- `prompt`, `options` (Liste), `solution`: Nummer der richtigen Option, **ab 0 gezählt** (a = 0, b = 1, c = 2)

**True/False** – `"type": "tf"`
- `prompt`, `solution`: `true` oder `false`, `points`: Punkte für die Entscheidung
- optional Zeilenangabe: `line_points` (z. B. 1) und `lines`: Liste der richtigen Angaben, z. B. `["8-9", "8", "9"]`. Schüler bekommen ein Feld „Line(s)“; die Zeile zählt nur, wenn True/False stimmt. „l. 8 – 9“, „8 to 9“, „8,9“ werden automatisch als „8-9“ gelesen.

**Punkte 0** sind erlaubt (z. B. Reflexion, Rollenabfrage): dann erscheint keine Punktangabe.

**Writing** – `"type": "writing"`
- `prompt`, optional `min_words`, `max_words`; wird von der Lehrkraft bewertet

Die Lösungen werden beim Import vom Server abgetrennt und sind für Schüler nie sichtbar.
