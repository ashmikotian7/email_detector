import json
import os
import sqlite3
import joblib
import pandas as pd
from sklearn.ensemble import VotingClassifier
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, confusion_matrix, f1_score, precision_score, recall_score
from sklearn.model_selection import train_test_split
from sklearn.naive_bayes import MultinomialNB
from sklearn.pipeline import Pipeline
from preprocessing import clean_text


def _resolve_dataset_path(base_dir: str) -> str:
    """Prefer the large ham_spam_emails.csv dataset if available, else dataset/spam.csv."""
    large_dataset = os.path.join(base_dir, "ham_spam_emails", "ham_spam_emails.csv")
    if os.path.exists(large_dataset):
        return large_dataset
    return os.path.join(base_dir, "dataset", "spam.csv")


def _load_feedback_rows(base_dir: str) -> pd.DataFrame:
    """Load user-corrected emails from SQLite email_feedback if available."""
    db_path = os.environ.get("DB_PATH", os.path.join(base_dir, "spam_detector.db"))
    if not os.path.exists(db_path):
        return pd.DataFrame(columns=["cleaned_text", "label_num"])
    try:
        with sqlite3.connect(db_path) as conn:
            has_table = conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='email_feedback'"
            ).fetchone()
            if not has_table:
                return pd.DataFrame(columns=["cleaned_text", "label_num"])
            rows = conn.execute(
                "SELECT subject, body, true_label FROM email_feedback"
            ).fetchall()
    except Exception:
        return pd.DataFrame(columns=["cleaned_text", "label_num"])

    if not rows:
        return pd.DataFrame(columns=["cleaned_text", "label_num"])

    records = []
    for subject, body, true_label in rows:
        cleaned = clean_text(f"{subject or ''} {body or ''}".strip())
        if cleaned:
            records.append({"cleaned_text": cleaned, "label_num": int(true_label)})
    return pd.DataFrame(records, columns=["cleaned_text", "label_num"])


def train_and_save_model(return_metrics=False):
    print("==================================================")
    print("      EMAIL SPAM DETECTION - MODEL TRAINING       ")
    print("==================================================")

    base_dir = os.path.dirname(os.path.abspath(__file__))
    dataset_path = _resolve_dataset_path(base_dir)
    print(f"\n[1] Loading dataset from: {dataset_path}")

    # Load only needed columns when reading the large CSV
    header_cols = pd.read_csv(dataset_path, nrows=0).columns.tolist()
    if "processed_message" in header_cols:
        df = pd.read_csv(dataset_path, usecols=["label", "processed_message"])
        text_col = "processed_message"
        already_preprocessed = True
    else:
        df = pd.read_csv(dataset_path)
        text_col = "text"
        already_preprocessed = False

    print(f"    Total rows loaded: {len(df)}")
    df = df.dropna(subset=[text_col, "label"])

    # Normalize labels to 0 (ham) and 1 (spam)
    if pd.api.types.is_numeric_dtype(df["label"]):
        df["label_num"] = df["label"].astype(int)
    else:
        df["label_num"] = df["label"].astype(str).str.strip().str.lower().map({"ham": 0, "spam": 1})
        df = df.dropna(subset=["label_num"])
        df["label_num"] = df["label_num"].astype(int)

    # 2. Data Preprocessing (Pandas + Regex + NLTK)
    print("\n[2] Preprocessing & deduplicating email text...")
    if already_preprocessed:
        # processed_message is already lowercased/stemmed; strip non-letters to match clean_text()
        df["cleaned_text"] = (
            df[text_col]
            .astype(str)
            .str.lower()
            .str.replace(r"[^a-z\s]", " ", regex=True)
            .str.replace(r"\s+", " ", regex=True)
            .str.strip()
        )
    else:
        df["cleaned_text"] = df[text_col].astype(str).apply(clean_text)

    df = df[df["cleaned_text"] != ""]

    # Merge any user-corrected feedback from SQLite so periodic retrains learn from real inbox data
    feedback_df = _load_feedback_rows(base_dir)
    if not feedback_df.empty:
        df = pd.concat([df[["cleaned_text", "label_num"]], feedback_df], ignore_index=True)
        print(f"    Merged {len(feedback_df)} user feedback corrections from SQLite.")

    before_dedup = len(df)
    df = df.drop_duplicates(subset=["cleaned_text"]).reset_index(drop=True)
    print(f"    Unique non-empty emails: {len(df)} (removed {before_dedup - len(df)} duplicates)")
    print(f"    Class distribution (0=HAM, 1=SPAM):\n{df['label_num'].value_counts().to_string()}")

    X = df["cleaned_text"]
    y = df["label_num"]

    # 3. Train-Test Split (Scikit-learn)
    print("\n[3] Splitting dataset (80% Train, 20% Test)...")
    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.2, random_state=42, stratify=y
    )
    print(f"    Training samples: {len(X_train)}")
    print(f"    Testing samples:  {len(X_test)}")

    # 4 & 5. Feature Extraction (TF-IDF) & Model Training (Soft-Voting Ensemble)
    # Combines LogisticRegression(C=5.0) + MultinomialNB(alpha=0.2) with 100k features
    # and a balanced 0.55 threshold to catch more SPAM while keeping HAM false positives low.
    spam_threshold = float(os.environ.get("SPAM_THRESHOLD", "0.55"))
    print("\n[4 & 5] Creating ML Pipeline (TF-IDF Vectorizer + Ensemble [LogReg + MNB])...")
    ensemble = VotingClassifier(
        estimators=[
            ("lr", LogisticRegression(C=5.0, max_iter=500, solver="liblinear")),
            ("mnb", MultinomialNB(alpha=0.2)),
        ],
        voting="soft",
        weights=[2, 1],
    )
    pipeline = Pipeline([
        ("tfidf", TfidfVectorizer(ngram_range=(1, 2), max_features=100000, min_df=2, sublinear_tf=True)),
        ("clf", ensemble),
    ])

    pipeline.fit(X_train, y_train)
    print("    Training complete!")

    # 6. Model Evaluation
    print(f"\n[6] Evaluating model on Test Data (spam_threshold={spam_threshold:.2f})...")
    y_probs = pipeline.predict_proba(X_test)[:, 1]
    y_pred = (y_probs >= spam_threshold).astype(int)

    acc = accuracy_score(y_test, y_pred)
    prec = precision_score(y_test, y_pred, zero_division=0)
    rec = recall_score(y_test, y_pred, zero_division=0)
    f1 = f1_score(y_test, y_pred, zero_division=0)
    cm = confusion_matrix(y_test, y_pred)

    print(f"    - Accuracy:        {acc:.4f} ({acc * 100:.2f}%)")
    print(f"    - Precision:       {prec:.4f}")
    print(f"    - Recall:          {rec:.4f}")
    print(f"    - F1-Score:        {f1:.4f}")
    print(f"    - Confusion Matrix:\n{cm}")

    # 7. Model Storage (Joblib .pkl)
    # Clear unused discarded n-grams in stop_words_ to avoid multi-hundred-MB RAM bloat
    pipeline.named_steps["tfidf"].stop_words_ = set()
    models_dir = os.path.join(base_dir, "models")
    os.makedirs(models_dir, exist_ok=True)
    model_save_path = os.path.join(models_dir, "spam_model.pkl")
    joblib.dump(pipeline, model_save_path, compress=3)
    print(f"\n[7] Model pipeline saved successfully to: {model_save_path}")

    metrics = {
        "accuracy": round(float(acc * 100), 2),
        "precision": round(float(prec * 100), 2),
        "recall": round(float(rec * 100), 2),
        "f1_score": round(float(f1 * 100), 2),
        "spam_threshold": spam_threshold,
        "train_samples": len(X_train),
        "test_samples": len(X_test),
        "total_samples": len(df),
    }
    metrics_path = os.path.join(models_dir, "model_metrics.json")
    with open(metrics_path, "w", encoding="utf-8") as f:
        json.dump(metrics, f, indent=2)

    if return_metrics:
        return pipeline, metrics
    return pipeline


if __name__ == "__main__":
    train_and_save_model()
