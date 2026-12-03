// "Email to client": a Gmail compose window in Temima's own account, pre-filled
// so she only reviews and presses Send (clientPortalDesign.md → Sending).
// authuser picks momentsbytemima@gmail.com when she is signed in to several
// Google accounts.

export const SENDER = "momentsbytemima@gmail.com";

export function gmailDraftUrl({to, clientName, title, link}) {
    const params = new URLSearchParams({
        authuser: SENDER,
        view: "cm",
        fs: "1",
        to: to ?? "",
        su: title ? `Your photos: ${title}` : "Your photos",
        body: draftBody({clientName, link}),
    });
    return `https://mail.google.com/mail/?${params}`;
}

export function draftBody({clientName, link}) {
    const firstName = (clientName ?? "").trim().split(/\s+/)[0];
    return [
        firstName ? `Hi ${firstName},` : "Hi,",
        "",
        "Your photos are ready! You can view and download them here:",
        "",
        link,
        "",
        "The link is private to you, so feel free to share it with family.",
        "",
        "Warmly,",
        "Temima",
    ].join("\n");
}
