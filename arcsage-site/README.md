# ArcSage website

Single-file static site for ArcSage, a director-led One Person Company film studio in Ahmedabad.

- `index.html` contains everything (HTML, CSS, JS). The only external requests are for Google Fonts.
- Hero: a 2.39:1 film frame with a generated sun rising on an arc over the city. It is drawn on canvas, and with reduced motion it shows a still frame.
- Open the file in a browser, or deploy the folder to any static host (Cloudflare Pages, Netlify, GitHub Pages).

## Before launch
- **Work section**: swap the placeholder stills for real film thumbnails and links (the `.reel` figures).
- **Contact email**: `hello@arcsage.co` is a placeholder. Change it in the mailto link and in the form script.
- **Enquiry form**: it currently opens the visitor's email app. To collect enquiries directly, point it at a form backend such as HubSpot Forms.
- The site lists no prices, by design.
