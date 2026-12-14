import os
import sys
import joblib
from preprocessing import clean_text

MODEL_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "models", "spam_model.pkl")
# Require higher spam probability (default 0.70 instead of 0.50) to avoid flagging HAM emails as SPAM
SPAM_THRESHOLD = float(os.environ.get("SPAM_THRESHOLD", "0.70"))


def get_pipeline():
    """Load the saved ML pipeline, or train it first if missing."""
    if not os.path.exists(MODEL_PATH):
        print("[!] Model file not found. Training model first...")
        import train
        train.train_and_save_model()
    return joblib.load(MODEL_PATH)


def predict_email(text: str, pipeline=None, threshold: float = SPAM_THRESHOLD) -> dict:
    """
    Preprocess email text and classify it as SPAM or HAM
    using the saved TF-IDF + classifier pipeline and a precision-first threshold.
    """
    if pipeline is None:
        pipeline = get_pipeline()

    cleaned = clean_text(text)
    if not cleaned:
        return {
            "prediction": "HAM",
            "is_spam": False,
            "confidence": 100.0,
            "spam_probability": 0.0,
            "ham_probability": 100.0,
            "cleaned_text": cleaned,
        }

    probabilities = pipeline.predict_proba([cleaned])[0]
    ham_prob_raw = float(probabilities[0])
    spam_prob_raw = float(probabilities[1])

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
