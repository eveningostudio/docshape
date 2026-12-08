# Renders docs/images/demo.gif with VHS (https://github.com/charmbracelet/vhs).
#
#   npm run build
#   vhs docs/demo.tape
#
# Run from the repository root. Makes two real calls to claude-haiku-5-5
# (under one cent): ANTHROPIC_API_KEY must be in .env or the environment.

Output docs/images/demo.gif

Set Shell "bash"
Set FontSize 14
Set Width 1440
Set Height 700
Set Padding 20
Set TypingSpeed 35ms

# `docshape` as the installed package would provide it.
Hide
Type 'docshape() { node dist/cli.js "$@"; }; clear'
Enter
Show

Type "docshape schemas"
Sleep 400ms
Enter
Sleep 2.5s

Type "docshape extract eval/documents/receipt-photo.jpg -s receipt -m claude-haiku-5-5 | head -24"
Sleep 400ms
Enter
Wait+Screen@30s /out tokens/
Sleep 4s

Type "clear"
Enter
Type "docshape extract eval/documents/invoice-it-professional.pdf -s italian-invoice -m claude-haiku-5-5 -o invoice.json"
Sleep 400ms
Enter
Wait+Screen@30s /out tokens/
Sleep 1s
Type "head -12 invoice.json"
Sleep 400ms
Enter
Sleep 5s

Hide
Type "rm -f invoice.json"
Enter
