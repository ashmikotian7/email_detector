import os
import re
import sys
import joblib
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics.pairwise import cosine_similarity
from preprocessing import clean_text

MODEL_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "models", "spam_model.pkl")
# Balanced threshold (0.55) to catch spam reliably while avoiding HAM false positives
SPAM_THRESHOLD = float(os.environ.get("SPAM_THRESHOLD", "0.55"))


def _build_feedback_text(sender: str, subject: str, body: str) -> str:
    """Combine sender domain/tokens with cleaned subject+body for adaptive feedback learning."""
    sender_clean = re.sub(r"[^a-z0-9]+", " ", (sender or "").lower()).strip()
    sender_tokens = " ".join(f"sender_{tok}" for tok in sender_clean.split() if len(tok) > 1)
    content_clean = clean_text(f"{subject} {body}".strip())
    return f"{sender_tokens} {content_clean}".strip()


def build_feedback_model(feedback_rows: list[dict]):
    """
    Build a lightweight adaptive TF-IDF (+ LogisticRegression when >=2 classes exist)
    model from a user's corrected emails. Returns None if no feedback exists.
    """
    if not feedback_rows:
        return None

    texts = []
    labels = []
    for row in feedback_rows:
        fb_text = _build_feedback_text(row.get("sender", ""), row.get("subject", ""), row.get("body", ""))
        if fb_text:
            texts.append(fb_text)
            labels.append(int(row["true_label"]))

    if not texts:
        return None

    vectorizer = TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True, min_df=1)
    matrix = vectorizer.fit_transform(texts)
    unique_labels = set(labels)

    clf = None
    if len(unique_labels) >= 2:
        clf = LogisticRegression(C=3.0, max_iter=500, solver="liblinear")
        clf.fit(matrix, labels)

    return {
        "vectorizer": vectorizer,
        "matrix": matrix,
        "labels": labels,
        "clf": clf,
        "single_label": next(iter(unique_labels)) if len(unique_labels) == 1 else None,
    }


def _predict_feedback_adjustment(feedback_model, sender: str, subject: str, body: str):
    """Return (feedback_spam_prob, blend_weight) based on TF-IDF similarity and classifier."""
    if not feedback_model:
        return None, 0.0

    fb_text = _build_feedback_text(sender, subject, body)
    if not fb_text:
        return None, 0.0

    vec = feedback_model["vectorizer"].transform([fb_text])
    sims = cosine_similarity(vec, feedback_model["matrix"])[0]
    max_sim = float(sims.max()) if len(sims) else 0.0

    # Ignore emails that have little/no overlap with any user feedback
    if max_sim < 0.15:
        return None, 0.0

    if feedback_model["clf"] is not None:
        fb_spam_prob = float(feedback_model["clf"].predict_proba(vec)[0][1])
        weight = min(0.85, 0.45 + max_sim * 0.5)
        return fb_spam_prob, weight

    # 1-class fallback before the user has corrected both SPAM and HAM examples
    if max_sim < 0.25:
        return None, 0.0
    fb_spam_prob = float(feedback_model["single_label"])
    weight = min(0.80, max_sim * 0.9)
    return fb_spam_prob, weight


def get_pipeline():
    """Load the saved ML pipeline, or train it first if missing."""
    if not os.path.exists(MODEL_PATH):
        print("[!] Model file not found. Training model first...")
        import train
        train.train_and_save_model()
    return joblib.load(MODEL_PATH)


def predict_email(
    text: str,
    pipeline=None,
    threshold: float = SPAM_THRESHOLD,
    sender: str = "",
    subject: str = "",
    feedback_model=None,
) -> dict:
    """
    Preprocess email text and classify it as SPAM or HAM using the saved
    TF-IDF + Ensemble pipeline, optionally blended with the user's adaptive feedback model.
    """
    if pipeline is None:
        pipeline = get_pipeline()

    cleaned = clean_text(text)
    if not cleaned and not feedback_model:
        return {
            "prediction": "HAM",
            "is_spam": False,
            "confidence": 100.0,
            "spam_probability": 0.0,
            "ham_probability": 100.0,
            "cleaned_text": cleaned,
        }

    if cleaned:
        probabilities = pipeline.predict_proba([cleaned])[0]
        spam_prob_raw = float(probabilities[1])
    else:
        spam_prob_raw = 0.0

    fb_spam_prob, weight = _predict_feedback_adjustment(feedback_model, sender, subject, text)
    if fb_spam_prob is not None and weight > 0.0:
        spam_prob_raw = (1.0 - weight) * spam_prob_raw + weight * fb_spam_prob

    ham_prob_raw = max(0.0, min(1.0, 1.0 - spam_prob_raw))
    spam_prob_raw = max(0.0, min(1.0, spam_prob_raw))

    is_spam = bool(spam_prob_raw >= threshold)
    label = "SPAM" if is_spam else "HAM"
    ham_prob = round(ham_prob_raw * 100, 2)
    spam_prob = round(spam_prob_raw * 100, 2)
    confidence = spam_prob if is_spam else ham_prob

    return {
        "prediction": label,
        "is_spam": is_spam,
        "confidence": confidence,
        "spam_probability": spam_prob,
        "ham_probability": ham_prob,
        "cleaned_text": cleaned,
    }


def interactive_terminal():
    pipeline = get_pipeline()
    print("=" * 60)
    print("       EMAIL SPAM DETECTION - TERMINAL CHECKER")
    print("=" * 60)
    print("Type or paste any email text below to test.")
    print("Type 'exit' or 'quit' to stop.\n")

    while True:
        try:
            user_input = input("\nEnter Email Text > ").strip()
            if not user_input:
                continue
            if user_input.lower() in ["exit", "quit", "q"]:
                print("Exiting. Goodbye!")
                break

            result = predict_email(user_input, pipeline)

            print("-" * 45)
            if result["is_spam"]:
                print(" Result:     SPAM")
            else:
                print(" Result:     HAM (Legitimate Email)")
            print(f" Confidence: {result['confidence']:.2f}%")
            print(f" Cleaned:    {result['cleaned_text']}")
            print("-" * 45)

        except KeyboardInterrupt:
            print("\nExiting. Goodbye!")
            break


if __name__ == "__main__":
    if len(sys.argv) > 1:
        raw_text = " ".join(sys.argv[1:])
        result = predict_email(raw_text)
        print("\n" + "=" * 40)
        print(f"Result:     {result['prediction']}")
        print(f"Confidence: {result['confidence']:.2f}%")
        print(f"Cleaned:    {result['cleaned_text']}")
        print("=" * 40)
    else:
        interactive_terminal()
