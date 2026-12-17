class PostsController < ApplicationController
  rescue_from ActiveRecord::RecordNotFound do
    render json: { error: "There is no such post." }, status: :not_found
  end

  def index
    render json: Post.order(created_at: :desc).limit(50)
  end

  def show
    render json: Post.find(params[:id])
  end

  def create
    post = Post.new(post_params)
    if post.save
      render json: post, status: :created
    else
      render json: { errors: post.errors.full_messages }, status: :unprocessable_content
    end
  end

  def destroy
    Post.find(params[:id]).destroy!
    head :no_content
  end

  private

  def post_params
    {
      title: params[:title],
      content: params[:content],
      author_email: params[:authorEmail]
    }
  end
end
