terraform {
  backend "gcs" {
    bucket = "muratyazgan-hw1-tfstate"
    prefix = "bootstrap/gcp"
  }
}
